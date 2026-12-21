//! Перевод Autodesk Inventor (.ipt / .iam) в STEP прямо в браузере.
//!
//! Файл не покидает компьютер пользователя: декодер и писатель STEP работают
//! внутри WebAssembly-модуля. Используются открытые крейты cadmpeg (Apache-2.0).

use std::io::Cursor;

use cadmpeg_codec_inventor::InventorCodec;
use cadmpeg_codec_step::StepCodec;
use cadmpeg_ir::codec::write::{EncodeInput, Encoder};
use cadmpeg_ir::{Codec, DecodeOptions};
use wasm_bindgen::prelude::*;

/// Выполняется при загрузке модуля: паники Rust выводятся в консоль с текстом.
#[wasm_bindgen(start)]
pub fn start() {
    console_error_panic_hook::set_once();
}

/// Переводит содержимое файла .ipt или .iam в текст STEP (AP214).
///
/// Возвращает байты файла STEP (ISO 10303-21). При ошибке — строку с описанием.
#[wasm_bindgen]
pub fn ipt_to_step(input: &[u8]) -> Result<Vec<u8>, JsValue> {
    let mut reader = Cursor::new(input);
    let decoded = InventorCodec
        .decode(&mut reader, &DecodeOptions::default())
        .map_err(|error| JsValue::from_str(&format!("Не удалось прочитать файл: {error:?}")))?;
    let (ir, _report, fidelity) = decoded.into_parts();

    let mut encode = EncodeInput::new(&ir, Some(&fidelity));
    encode.unedited = true;
    let plan = StepCodec::default()
        .plan(encode)
        .map_err(|error| JsValue::from_str(&format!("Не удалось записать STEP: {error:?}")))?;

    let mut out = Vec::new();
    plan.write_to(&mut out)
        .map_err(|error| JsValue::from_str(&format!("Не удалось записать STEP: {error:?}")))?;
    Ok(out)
}
