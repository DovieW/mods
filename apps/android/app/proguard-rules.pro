-keepclasseswithmembernames class * {
    native <methods>;
}

# JSch selects its SSH implementations by name. JGit loads message bundles by class name.
-keep class com.jcraft.jsch.** { <init>(); }
-keep class * extends org.eclipse.jgit.nls.TranslationBundle { *; }
-keepattributes Signature,InnerClasses,EnclosingMethod
# Optional desktop agents, GSSAPI and logging adapters are not used by direct SSH.
-dontwarn com.sun.jna.**
-dontwarn org.ietf.jgss.**
-dontwarn org.newsclub.net.unix.**
-dontwarn org.apache.logging.log4j.**
# JGit monitoring and PID locks for automatic GC are disabled on Android.
-dontwarn java.lang.ProcessHandle
-dontwarn java.lang.management.ManagementFactory
-dontwarn javax.management.**
