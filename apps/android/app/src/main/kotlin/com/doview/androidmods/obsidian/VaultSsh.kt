package com.doview.androidmods.obsidian

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import com.jcraft.jsch.Identity
import com.jcraft.jsch.JSch
import java.io.ByteArrayOutputStream
import java.io.DataOutputStream
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.Signature
import java.security.interfaces.RSAPublicKey
import java.util.Base64
import org.eclipse.jgit.transport.CredentialsProvider
import org.eclipse.jgit.transport.RemoteSession
import org.eclipse.jgit.transport.SshSessionFactory
import org.eclipse.jgit.transport.URIish
import org.eclipse.jgit.transport.ssh.jsch.JschSession
import org.eclipse.jgit.util.FS

private const val KEY = "obsidian.github.ssh.v1"
private const val HOST = "github.com"
// https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/githubs-ssh-key-fingerprints
private const val KNOWN = "github.com ecdsa-sha2-nistp256 AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTYAAABBBEmKSENjQEezOmxkZMy7opKgwFB9nkt5YRrYMjNuG5N87uRgg6CLrbo5wAdT/y6v0mKV0U2w0WZ2YB/++Tpockg="

private fun packet(vararg fields: ByteArray): ByteArray {
    val bytes = ByteArrayOutputStream()
    DataOutputStream(bytes).use { out ->
        fields.forEach { out.writeInt(it.size); out.write(it) }
    }
    return bytes.toByteArray()
}

internal class VaultIdentity(private val alias: String = KEY) : Identity {
    private val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    fun exists() = store.containsAlias(alias)

    fun generate() {
        check(!exists())
        KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_RSA, "AndroidKeyStore").apply {
            initialize(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
                .setKeySize(3072)
                .setDigests(KeyProperties.DIGEST_SHA256, KeyProperties.DIGEST_SHA512)
                .setSignaturePaddings(KeyProperties.SIGNATURE_PADDING_RSA_PKCS1)
                .build())
        }.generateKeyPair()
    }

    override fun getPublicKeyBlob(): ByteArray {
        val pub = store.getCertificate(alias).publicKey as RSAPublicKey
        return packet("ssh-rsa".toByteArray(), pub.publicExponent.toByteArray(), pub.modulus.toByteArray())
    }

    fun publicLine() = "ssh-rsa " + Base64.getEncoder().encodeToString(publicKeyBlob) + " Android-Mods"
    override fun getSignature(data: ByteArray, algorithm: String): ByteArray? {
        val digest = when (algorithm) {
            "rsa-sha2-256" -> "SHA256withRSA"
            "rsa-sha2-512" -> "SHA512withRSA"
            else -> return null
        }
        val signer = Signature.getInstance(digest)
        signer.initSign(store.getKey(alias, null) as java.security.PrivateKey)
        signer.update(data)
        return packet(algorithm.toByteArray(), signer.sign())
    }

    override fun getSignature(data: ByteArray) = getSignature(data, "rsa-sha2-512")
    override fun getAlgName() = "ssh-rsa"
    override fun getName() = alias
    override fun setPassphrase(passphrase: ByteArray?) = false
    override fun isEncrypted() = false
    override fun clear() = Unit
}

internal object VaultSsh : SshSessionFactory() {
    override fun getType() = "android-keystore"
    override fun getSession(uri: URIish, credentialsProvider: CredentialsProvider?, fs: FS, tms: Int): RemoteSession {
        require(uri.host == HOST && uri.user == "git" && uri.port in listOf(-1, 22) && uri.pass == null)
        return connect(uri, VaultIdentity(), KNOWN)
    }

    internal fun connect(uri: URIish, identity: VaultIdentity, known: String): RemoteSession {
        return JschSession(authenticate(uri, identity, known), uri)
    }

    fun test(): String {
        val session = authenticate(URIish("ssh://git@github.com"), VaultIdentity(), KNOWN)
        try {
            val channel = session.openChannel("shell") as com.jcraft.jsch.ChannelShell
            val greeting = ByteArrayOutputStream()
            channel.setPty(false)
            channel.setOutputStream(greeting)
            channel.setExtOutputStream(greeting)
            channel.connect(8000)
            repeat(40) {
                if (!channel.isClosed) Thread.sleep(50)
            }
            val account = Regex("Hi ([a-zA-Z0-9_./-]{1,160})!").find(greeting.toString("UTF-8"))?.groupValues?.get(1)
            if (account != null) return "Connected to GitHub as $account."
        } catch (_: com.jcraft.jsch.JSchException) {
            // GitHub authenticates but does not provide an interactive shell.
        } finally { session.disconnect() }
        return "GitHub accepted this key."
    }

    private fun authenticate(uri: URIish, identity: VaultIdentity, known: String): com.jcraft.jsch.Session {
        val session = JSch().apply {
            setKnownHosts((known + "\n").byteInputStream())
            addIdentity(identity, null)
        }.getSession(uri.user, uri.host, if (uri.port > 0) uri.port else 22)
        try {
            session.setConfig("PreferredAuthentications", "publickey")
            session.setConfig("PubkeyAcceptedAlgorithms", "rsa-sha2-512,rsa-sha2-256")
            session.setConfig("server_host_key", "ecdsa-sha2-nistp256")
            session.setConfig("StrictHostKeyChecking", "yes")
            session.timeout = 60_000
            session.connect(20_000)
            return session
        } catch (failure: Exception) {
            session.disconnect()
            throw failure
        }
    }
}
