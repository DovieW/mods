use serde_json::{json, Value};
use std::{
    env,
    io::{self, BufRead, BufReader, Read, Write},
    net::{Ipv4Addr, TcpListener, TcpStream},
    time::Duration,
};

const MAX: u64 = 65_536;

fn line(reader: &mut impl BufRead) -> io::Result<Value> {
    let mut bytes = Vec::new();
    if reader.take(MAX + 1).read_until(b'\n', &mut bytes)? == 0 || bytes.len() as u64 > MAX {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "invalid message size",
        ));
    }
    Ok(serde_json::from_slice(&bytes)?)
}

pub fn serve(first: &Value) -> io::Result<()> {
    let token = first["token"]
        .as_str()
        .filter(|token| token.len() == 64 && token.bytes().all(|byte| byte.is_ascii_hexdigit()))
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "invalid token"))?;
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
    crate::respond(
        io::stdout().lock(),
        &json!({"port":listener.local_addr()?.port()}),
    )?;
    let (send, receive) = std::sync::mpsc::sync_channel(1);
    std::thread::spawn(move || {
        let mut input = io::stdin().lock();
        while let Ok(reply) = crate::read_request(&mut input) {
            if send.send(reply).is_err() {
                return;
            }
        }
        std::process::exit(0);
    });
    for connection in listener.incoming() {
        let mut stream = connection?;
        stream.set_read_timeout(Some(Duration::from_secs(2)))?;
        stream.set_write_timeout(Some(Duration::from_secs(2)))?;
        let Ok(mut request) = line(&mut BufReader::new(&stream)) else {
            continue;
        };
        if request["token"].as_str() != Some(token) {
            continue;
        }
        let Some(object) = request.as_object_mut() else {
            continue;
        };
        object.remove("token");
        crate::respond(io::stdout().lock(), &request)?;
        let reply = receive
            .recv_timeout(Duration::from_secs(100))
            .map_err(|_| io::Error::new(io::ErrorKind::TimedOut, "browser did not respond"))?;
        let _ = writeln!(stream, "{reply}");
    }
    Ok(())
}

pub fn call(port: u16, request: Value) -> io::Result<Value> {
    let token = env::var("BROWSER_MODS_AGENT_TOKEN")
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "set BROWSER_MODS_AGENT_TOKEN"))?;
    let mut request = request
        .as_object()
        .cloned()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "expected a JSON object"))?;
    request.insert("token".into(), json!(token));
    let mut stream = TcpStream::connect((Ipv4Addr::LOCALHOST, port))?;
    stream.set_read_timeout(Some(Duration::from_secs(105)))?;
    stream.set_write_timeout(Some(Duration::from_secs(2)))?;
    writeln!(stream, "{}", Value::Object(request))?;
    line(&mut BufReader::new(stream))
}

pub fn cli(port: &str) -> anyhow::Result<()> {
    let port = port.parse::<u16>()?;
    let request = line(&mut io::stdin().lock())?;
    println!("{}", call(port, request)?);
    Ok(())
}
