//! Bounded, order-preserving fan-out for independent blocking work (process
//! spawns, filesystem probes). Scoped threads, so the work may borrow.

use std::cell::Cell;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Condvar, Mutex, MutexGuard, PoisonError};

/// The most threads one fan-out runs, its nested ones included. The work waits
/// on processes and the disk, so this bounds what is asked of them at once
/// rather than matching cores.
const MAXIMUM_WORKERS: usize = 8;

thread_local! {
    /// The most workers a fan-out started on this thread may run. A worker gets
    /// its share of its parent's, so nested fan-outs never multiply.
    static WORKER_BUDGET: Cell<usize> = const { Cell::new(MAXIMUM_WORKERS) };
}

/// `items.iter().map(map)`, run on up to [`MAXIMUM_WORKERS`] threads. Results
/// come back in the order of `items`, and a panic in `map` reaches the caller.
/// Inside another fan-out's `map` it runs on that worker's share of the bound,
/// in place when the share is one. Blocks, so it belongs off the UI thread and
/// off the async workers.
pub(crate) fn map_concurrently<Item: Sync, Output: Send>(
    items: &[Item],
    map: impl Fn(&Item) -> Output + Sync,
) -> Vec<Output> {
    let budget = WORKER_BUDGET.get();
    let workers = items.len().min(budget);
    let is_too_few_to_share = workers <= 1;
    if is_too_few_to_share {
        return items.iter().map(map).collect();
    }
    // Each worker takes the next unclaimed item, so one slow item never holds
    // up a share of the others.
    let next_index = AtomicUsize::new(0);
    let share = budget / workers;
    let work = || {
        WORKER_BUDGET.set(share);
        let mut done = Vec::new();
        loop {
            let index = next_index.fetch_add(1, Ordering::Relaxed);
            let Some(item) = items.get(index) else {
                return done;
            };
            done.push((index, map(item)));
        }
    };
    let mut indexed: Vec<(usize, Output)> = std::thread::scope(|scope| {
        let handles: Vec<_> = (0..workers).map(|_| scope.spawn(work)).collect();
        handles.into_iter().flat_map(joined).collect()
    });
    indexed.sort_unstable_by_key(|(index, _)| *index);
    indexed.into_iter().map(|(_, output)| output).collect()
}

/// [`map_concurrently`] whose every mapped value is handed to `then` in the
/// order of `items`. A worker waits for its turn before it takes another item,
/// so no more mapped values exist at once than there are workers.
pub(crate) fn map_then_in_order<Item: Sync, Mapped, Output: Send>(
    items: &[Item],
    map: impl Fn(&Item) -> Mapped + Sync,
    then: impl FnMut(Mapped) -> Output + Send,
) -> Vec<Output> {
    let turns = Turns {
        state: Mutex::new(TurnState {
            next_index: 0,
            is_abandoned: false,
            then,
        }),
        passed: Condvar::new(),
    };
    let indexed: Vec<(usize, &Item)> = items.iter().enumerate().collect();
    let outputs = map_concurrently(&indexed, |&(index, item)| {
        // Declared before the lock, so it is dropped after the lock is released.
        let _abandon_on_panic = AbandonOnPanic(&turns);
        let mapped = map(item);
        let mut state = turns
            .passed
            .wait_while(turns.lock(), |state| {
                state.next_index != index && !state.is_abandoned
            })
            .unwrap_or_else(PoisonError::into_inner);
        if state.is_abandoned {
            return None;
        }
        let output = (state.then)(mapped);
        state.next_index += 1;
        turns.passed.notify_all();
        Some(output)
    });
    // `None` only follows a panic, which has already reached the caller.
    outputs.into_iter().flatten().collect()
}

/// Whose turn it is in a [`map_then_in_order`].
struct Turns<Then> {
    state: Mutex<TurnState<Then>>,
    passed: Condvar,
}

struct TurnState<Then> {
    next_index: usize,
    /// A worker panicked, so its turn never passes and nobody may wait for it.
    is_abandoned: bool,
    then: Then,
}

impl<Then> Turns<Then> {
    fn lock(&self) -> MutexGuard<'_, TurnState<Then>> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// Releases the waiting workers if its own unwinds.
struct AbandonOnPanic<'turns, Then>(&'turns Turns<Then>);

impl<Then> Drop for AbandonOnPanic<'_, Then> {
    fn drop(&mut self) {
        if std::thread::panicking() {
            self.0.lock().is_abandoned = true;
            self.0.passed.notify_all();
        }
    }
}

/// What a scoped thread returned, re-raising its panic on this thread.
pub(crate) fn joined<Output>(handle: std::thread::ScopedJoinHandle<'_, Output>) -> Output {
    handle
        .join()
        .unwrap_or_else(|panic| std::panic::resume_unwind(panic))
}

#[cfg(test)]
mod tests {
    use crate::util::execution::concurrent::{
        map_concurrently, map_then_in_order, MAXIMUM_WORKERS,
    };
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Barrier;

    /// Far more items than workers, so every worker takes several turns.
    const MANY_ITEMS: usize = 200;

    #[test]
    fn results_keep_the_order_of_the_items() {
        let items: Vec<usize> = (0..MANY_ITEMS).collect();
        let doubled = map_concurrently(&items, |item| item * 2);
        assert_eq!(
            doubled,
            items.iter().map(|item| item * 2).collect::<Vec<_>>()
        );
    }

    #[test]
    fn a_full_set_of_workers_runs_at_once() {
        // Every item waits for the others, so this only returns if they overlap.
        let barrier = Barrier::new(MAXIMUM_WORKERS);
        let items = [(); MAXIMUM_WORKERS];
        assert_eq!(
            map_concurrently(&items, |()| barrier.wait()).len(),
            MAXIMUM_WORKERS
        );
    }

    #[test]
    fn nested_fan_outs_share_one_bound() {
        let running = AtomicUsize::new(0);
        let most_at_once = AtomicUsize::new(0);
        let items = [(); MANY_ITEMS / MAXIMUM_WORKERS];
        map_concurrently(&items, |()| {
            map_concurrently(&items, |()| {
                let now = running.fetch_add(1, Ordering::SeqCst) + 1;
                most_at_once.fetch_max(now, Ordering::SeqCst);
                std::thread::yield_now();
                running.fetch_sub(1, Ordering::SeqCst);
            })
        });
        assert!(most_at_once.load(Ordering::SeqCst) <= MAXIMUM_WORKERS);
    }

    #[test]
    fn mapped_values_are_taken_in_order_and_never_outnumber_the_workers() {
        let held = AtomicUsize::new(0);
        let most_held = AtomicUsize::new(0);
        let items: Vec<usize> = (0..MANY_ITEMS).collect();
        let taken = map_then_in_order(
            &items,
            |&item| {
                most_held.fetch_max(held.fetch_add(1, Ordering::SeqCst) + 1, Ordering::SeqCst);
                item
            },
            |item| {
                held.fetch_sub(1, Ordering::SeqCst);
                item
            },
        );
        assert_eq!(taken, items);
        assert!(most_held.load(Ordering::SeqCst) <= MAXIMUM_WORKERS);
    }

    #[test]
    #[should_panic(expected = "the first item fails")]
    fn a_panic_releases_the_workers_waiting_their_turn() {
        let items: Vec<usize> = (0..MANY_ITEMS).collect();
        map_then_in_order(
            &items,
            |&item| assert!(item != 0, "the first item fails"),
            |()| (),
        );
    }

    #[test]
    fn no_items_is_no_work() {
        let items: [u8; 0] = [];
        assert_eq!(map_concurrently(&items, |item| *item), Vec::<u8>::new());
    }
}
