//! The pure pacing math, ported from the TypeScript under
//! `src/lib/usage/pacing/`: no I/O, no Tauri and no state. Every function takes
//! what it reads and returns what it decides, held to the TypeScript's own
//! output by the golden fixtures (`pacing/testing/golden_fixtures.rs`).

pub mod account_round;
pub mod load_shedding;
pub mod model_cost;
pub mod model_label;
pub mod policy;
pub mod reset_time;
pub mod subagent_steps;
pub mod token_price;
pub mod units;
pub mod usage_pace;
pub mod water_level;
pub mod week_reset;
