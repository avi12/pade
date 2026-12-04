//! What the sink does with one tool call, and the `PreToolUse` answer it
//! prints for Claude to read.

use serde::Serialize;
use std::time::Duration;

use crate::agents::running_model::pacing_control::PRE_TOOL_USE;

/// Hold the call, then answer (or say nothing, which lets it run as asked).
#[derive(Debug, Clone, PartialEq)]
pub(super) struct ToolAnswer {
    pub(super) hold: Option<Duration>,
    pub(super) answer: Option<PreToolUseAnswer>,
}

impl ToolAnswer {
    pub(super) const RUN_AS_ASKED: Self = Self {
        hold: None,
        answer: None,
    };

    /// The reason the call is refused, when it is.
    pub(super) fn denial(&self) -> Option<&'static str> {
        match self.answer.as_ref()?.hook_specific_output.decision {
            PermissionDecision::Deny { reason } => Some(reason),
            PermissionDecision::Allow { .. } => None,
        }
    }

    pub(super) fn deny(reason: &'static str) -> Self {
        Self {
            hold: None,
            answer: Some(PreToolUseAnswer::deciding(PermissionDecision::Deny {
                reason,
            })),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct PreToolUseAnswer {
    hook_specific_output: HookSpecificOutput,
}

impl PreToolUseAnswer {
    pub(super) fn deciding(decision: PermissionDecision) -> Self {
        Self {
            hook_specific_output: HookSpecificOutput {
                hook_event_name: PRE_TOOL_USE,
                decision,
            },
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct HookSpecificOutput {
    hook_event_name: &'static str,
    #[serde(flatten)]
    decision: PermissionDecision,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "permissionDecision", rename_all = "camelCase")]
pub(super) enum PermissionDecision {
    Deny {
        #[serde(rename = "permissionDecisionReason")]
        reason: &'static str,
    },
    Allow {
        /// The tool's whole input, whose shape is the tool's.
        #[serde(rename = "updatedInput")]
        updated_input: serde_json::Value,
    },
}
