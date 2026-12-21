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

/// Размещения деталей внутри сборки (.iam) в виде JSON.
///
/// Возвращает `{"occurrences":[{id,prototype,transform}], "products":[{id,kind,source_name,label,storage}]}`.
/// Вхождение ссылается на определение через `prototype`; определение, которое
/// хранится в отдельном файле, имеет `storage.kind == "file"` или `"external"`
/// с путём к файлу детали.
#[wasm_bindgen]
pub fn inventor_placements(input: &[u8]) -> Result<String, JsValue> {
    let mut reader = Cursor::new(input);
    let decoded = InventorCodec
        .decode(&mut reader, &DecodeOptions::default())
        .map_err(|error| JsValue::from_str(&format!("Не удалось прочитать файл: {error:?}")))?;
    let (ir, _report, _fidelity) = decoded.into_parts();
    let json = ir
        .to_canonical_json()
        .map_err(|error| JsValue::from_str(&format!("Не удалось разобрать структуру: {error:?}")))?;
    let value: serde_json::Value = serde_json::from_str(&json)
        .map_err(|error| JsValue::from_str(&format!("Не удалось разобрать структуру: {error}")))?;
    let mut occurrences = Vec::new();
    let mut products = Vec::new();
    collect_placements(&value, &mut occurrences, &mut products);
    Ok(serde_json::json!({ "occurrences": occurrences, "products": products }).to_string())
}

fn collect_placements(
    value: &serde_json::Value,
    occurrences: &mut Vec<serde_json::Value>,
    products: &mut Vec<serde_json::Value>,
) {
    use serde_json::{json, Value};
    match value {
        Value::Object(map) => {
            if map.contains_key("prototype") {
                occurrences.push(json!({
                    "id": map.get("id").cloned().unwrap_or(Value::Null),
                    "prototype": map["prototype"],
                    "transform": map.get("transform").cloned().unwrap_or(Value::Null),
                }));
            }
            if map.contains_key("storage") && map.contains_key("id") {
                products.push(json!({
                    "id": map["id"],
                    "kind": map.get("kind").cloned().unwrap_or(Value::Null),
                    "source_name": map.get("source_name").cloned().unwrap_or(Value::Null),
                    "label": map.get("label").cloned().unwrap_or(Value::Null),
                    "storage": map["storage"],
                }));
            }
            for child in map.values() {
                collect_placements(child, occurrences, products);
            }
        }
        Value::Array(items) => {
            for child in items {
                collect_placements(child, occurrences, products);
            }
        }
        _ => {}
    }
}
