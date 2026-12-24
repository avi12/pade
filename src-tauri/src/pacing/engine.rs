//! The pacing engine's state, in its SHADOW phase (`docs/pacing-engine.md`):
//! what the windows report (`facts`, `registry`), the burn each account keeps
//! (`samples`), the pure decision over them (`decision`) and the log that holds
//! it against what the TypeScript did (`shadow`).

pub mod decision;
pub mod facts;
pub mod registry;
pub mod samples;
pub mod shadow;
