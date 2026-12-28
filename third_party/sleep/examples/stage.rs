//! Stages the list of f64 on standard input without the web page, to compare the two.
use std::io::Read;
fn main() {
    let mut b = Vec::new();
    std::io::stdin().read_to_end(&mut b).unwrap();
    let v: Vec<f64> = b.chunks_exact(8).map(|c| f64::from_le_bytes(c.try_into().unwrap())).collect();
    match sleep::stage(&v) {
        Ok((first, s)) => println!("{first} {}", s.iter().map(u8::to_string).collect::<String>()),
        Err(e) => println!("error {e}"),
    }
}
