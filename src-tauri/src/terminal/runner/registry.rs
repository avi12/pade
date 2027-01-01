//! Identity rules for the runner map: a runner's background threads act for
//! one spawned child, never for whatever later took over its id.

use std::collections::HashMap;
use std::process::Child;
use std::sync::{Arc, Mutex};

use crate::terminal::runner::Runner;

/// One spawned runner as its pumps and exit waiter know it: the map key it was
/// inserted under and the child that entry owned. A restart under the same id
/// inserts a new child, so the pair tells the old threads apart from the new.
#[derive(Clone)]
pub(super) struct RunnerIdentity {
    pub(super) registry_id: String,
    pub(super) child: Arc<Mutex<Child>>,
}

/// Whether another child now holds this runner's id, so anything the old one
/// emits would land on the new runner's dock row.
pub(super) fn is_superseded(runners: &HashMap<String, Runner>, identity: &RunnerIdentity) -> bool {
    runners
        .get(&identity.registry_id)
        .is_some_and(|runner| !Arc::ptr_eq(&runner.child, &identity.child))
}

/// Retire a runner whose process exited on its own: drop its entry only while
/// it is still this child's, so the id and its slot under the window limit
/// free up. Returns whether its exit should be announced (false once a newer
/// runner owns the id).
pub(super) fn retire(runners: &mut HashMap<String, Runner>, identity: &RunnerIdentity) -> bool {
    if is_superseded(runners, identity) {
        return false;
    }
    runners.remove(&identity.registry_id);
    true
}

/// Take every runner owned by `owner` out of the map, so the caller can stop
/// their processes after releasing the lock.
pub(super) fn take_owned(runners: &mut HashMap<String, Runner>, owner: &str) -> Vec<Runner> {
    let keys: Vec<String> = runners
        .iter()
        .filter(|(_, runner)| runner.owner == owner)
        .map(|(key, _)| key.clone())
        .collect();
    keys.iter().filter_map(|key| runners.remove(key)).collect()
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::sync::{Arc, Mutex};

    use crate::terminal::runner::registry::{is_superseded, retire, take_owned, RunnerIdentity};
    use crate::terminal::runner::{Runner, RunnerInfo};
    use crate::util::shell_command;

    fn spawn_identity(registry_id: &str) -> RunnerIdentity {
        let child = shell_command("exit 0").spawn().expect("shell spawns");
        RunnerIdentity {
            registry_id: registry_id.into(),
            child: Arc::new(Mutex::new(child)),
        }
    }

    fn runner(owner: &str, identity: &RunnerIdentity) -> Runner {
        Runner {
            owner: owner.into(),
            child: Arc::clone(&identity.child),
            info: RunnerInfo {
                id: identity.registry_id.clone(),
                command: String::new(),
                cwd: None,
                started_at: 0,
            },
        }
    }

    fn reap(identity: &RunnerIdentity) {
        let _ = identity.child.lock().expect("unpoisoned").wait();
    }

    #[test]
    fn a_runner_that_exits_on_its_own_frees_its_id() {
        let first = spawn_identity("window\0dev");
        let mut runners = HashMap::from([(first.registry_id.clone(), runner("window", &first))]);
        assert!(retire(&mut runners, &first));
        assert!(runners.is_empty());
        reap(&first);
    }

    #[test]
    fn an_old_exit_never_removes_or_announces_its_successor() {
        let old = spawn_identity("window\0dev");
        let new = spawn_identity("window\0dev");
        let mut runners = HashMap::from([(new.registry_id.clone(), runner("window", &new))]);
        assert!(is_superseded(&runners, &old));
        assert!(!retire(&mut runners, &old));
        assert!(runners.contains_key(&new.registry_id));
        reap(&old);
        reap(&new);
    }

    #[test]
    fn a_stopped_runner_still_announces_its_exit() {
        let stopped = spawn_identity("window\0dev");
        let mut runners = HashMap::new();
        assert!(!is_superseded(&runners, &stopped));
        assert!(retire(&mut runners, &stopped));
        reap(&stopped);
    }

    #[test]
    fn closing_a_window_takes_only_its_own_runners() {
        let mine = spawn_identity("closing\0dev");
        let theirs = spawn_identity("other\0dev");
        let mut runners = HashMap::from([
            (mine.registry_id.clone(), runner("closing", &mine)),
            (theirs.registry_id.clone(), runner("other", &theirs)),
        ]);
        let taken = take_owned(&mut runners, "closing");
        assert_eq!(taken.len(), 1);
        assert!(runners.contains_key(&theirs.registry_id));
        reap(&mine);
        reap(&theirs);
    }
}
