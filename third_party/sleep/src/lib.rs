//! Lets a web page call the sleep stager. Numbers go in as one list of f64:
//! start, end (ms), age, BMI, sex, count of beats, of movement rows, of temperatures,
//! then beats (ms, interval, amplitude), movement (ms, six values) and temperatures (ms, degrees).
//! Out comes one byte per 30 seconds: 1 deep, 2 light, 3 REM, 4 awake.
#![allow(dead_code)]
mod ported;

use ported::sleepstaging::pipeline::{correct_beats, stage_night_default, Inputs};

pub fn stage(v: &[f64]) -> Result<(i64, Vec<u8>), i32> {
    if v.len() < 8 {
        return Err(-1);
    }
    let (nb, nm, nt) = (v[5] as usize, v[6] as usize, v[7] as usize);
    if v.len() != 8 + nb * 3 + nm * 7 + nt * 2 {
        return Err(-1);
    }
    let (b, rest) = v[8..].split_at(nb * 3);
    let (m, t) = rest.split_at(nm * 7);
    let raw: Vec<(u64, u16, u16)> = b.chunks(3).map(|r| (r[0] as u64, r[1] as u16, r[2] as u16)).collect();
    let (ibi_timestamps, ibi_values) = correct_beats(&raw);
    if !ibi_values.iter().any(|r| r[2] == 1.0) {
        return Err(-2);
    }
    let acm_values: Vec<[f32; 6]> = m.chunks(7).map(|r| std::array::from_fn(|i| r[i + 1] as f32)).collect();
    let out = stage_night_default(
        &Inputs {
            acm_values: &acm_values,
            acm_timestamps: &m.chunks(7).map(|r| r[0] as i64).collect::<Vec<_>>(),
            ibi_values: &ibi_values,
            ibi_timestamps: &ibi_timestamps,
            temp_values: &t.chunks(2).map(|r| r[1] as f32).collect::<Vec<_>>(),
            temp_timestamps: &t.chunks(2).map(|r| r[0] as i64).collect::<Vec<_>>(),
            scalars: [v[2] as f32, v[3] as f32, v[4] as f32],
            bedtime: [v[0] as i64, v[1] as i64],
        },
        true,
        true,
    )
    .map_err(|_| -3)?;
    let first = *out.timestamps_ms.first().ok_or(-3)?;
    Ok((first, (0..out.stages.rows).map(|i| out.stages.at(i, 0) as u8).collect()))
}

#[cfg(target_arch = "wasm32")]
mod page {
    static mut INPUT: Vec<f64> = Vec::new();
    static mut OUTPUT: Vec<u8> = Vec::new();
    static mut FIRST: f64 = 0.0;

    /// Room for `n` numbers. The page has one thread, so plain statics are enough.
    #[no_mangle]
    pub extern "C" fn room(n: usize) -> *mut f64 {
        unsafe {
            *(&raw mut INPUT) = vec![0.0; n];
            (*(&raw mut INPUT)).as_mut_ptr()
        }
    }
    /// Count of 30 second steps, or a negative number when the night cannot be staged.
    #[no_mangle]
    pub extern "C" fn run() -> i32 {
        unsafe {
            match crate::stage(&*(&raw const INPUT)) {
                Ok((first, s)) => {
                    FIRST = first as f64;
                    *(&raw mut OUTPUT) = s;
                    (*(&raw const OUTPUT)).len() as i32
                }
                Err(e) => e,
            }
        }
    }
    #[no_mangle]
    pub extern "C" fn result() -> *const u8 {
        unsafe { (*(&raw const OUTPUT)).as_ptr() }
    }
    #[no_mangle]
    pub extern "C" fn first() -> f64 {
        unsafe { FIRST }
    }
}
