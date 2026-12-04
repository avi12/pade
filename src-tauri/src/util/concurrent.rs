//! Bounded, order-preserving fan-out for independent blocking work (process
//! spawns, filesystem probes). Scoped threads, so the work may borrow.

use std::cell::Cell;
use std::sync::atomic::{AtomicUsize, Ordering};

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

/// What a scoped thread returned, re-raising its panic on this thread.
pub(crate) fn joined<Output>(handle: std::thread::ScopedJoinHandle<'_, Output>) -> Output {
    handle
        .join()
        .unwrap_or_else(|panic| std::panic::resume_unwind(panic))
}

#[cfg(test)]
mod tests {
    use crate::util::concurrent::{map_concurrently, MAXIMUM_WORKERS};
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
    fn no_items_is_no_work() {
        let items: [u8; 0] = [];
        assert_eq!(map_concurrently(&items, |item| *item), Vec::<u8>::new());
    }
}
