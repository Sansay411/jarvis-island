//! Stops a turn that keeps making the same calls and getting the same
//! answers. The model already sees a `loop_warning` on the third identical
//! call; this is the hard stop after it: two steps in a row in which every
//! call repeats an earlier one and gets the very same result mean nothing
//! is changing, so the next step runs without tools and sums up.

use std::collections::hash_map::DefaultHasher;
use std::collections::HashMap;
use std::hash::{Hash, Hasher};

/// Steps in a row with nothing new before the turn is wound up.
pub const STUCK_STEPS: u32 = 2;

#[derive(Default)]
pub struct LoopGuard {
    /// (tool, arguments) → hash of the last result.
    seen: HashMap<(String, String), u64>,
    stuck: u32,
}

fn hash(s: &str) -> u64 {
    let mut h = DefaultHasher::new();
    s.hash(&mut h);
    h.finish()
}

impl LoopGuard {
    /// Record one step's calls with their result texts; true when the turn
    /// should stop calling tools.
    pub fn step<'a>(&mut self, calls: impl IntoIterator<Item = (&'a str, &'a str, &'a str)>) -> bool {
        let mut any = false;
        let mut all_same = true;
        for (name, args, result) in calls {
            any = true;
            let h = hash(result);
            let prev = self.seen.insert((name.to_string(), args.to_string()), h);
            if prev != Some(h) {
                all_same = false;
            }
        }
        if any && all_same {
            self.stuck += 1;
        } else {
            self.stuck = 0;
        }
        self.stuck >= STUCK_STEPS
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stops_only_when_nothing_changes_twice_in_a_row() {
        let mut g = LoopGuard::default();
        assert!(!g.step([("screen_capture", "{}", "a")]));
        // Same call, same result: one stuck step.
        assert!(!g.step([("screen_capture", "{}", "a")]));
        // The result changed: progress, the count starts over.
        assert!(!g.step([("screen_capture", "{}", "b")]));
        assert!(!g.step([("screen_capture", "{}", "b")]));
        assert!(g.step([("screen_capture", "{}", "b")]));
    }

    #[test]
    fn a_new_call_in_the_step_counts_as_progress() {
        let mut g = LoopGuard::default();
        g.step([("ui_find", "{\"q\":\"OK\"}", "none")]);
        assert!(!g.step([("ui_find", "{\"q\":\"OK\"}", "none")]));
        assert!(!g.step([("ui_find", "{\"q\":\"OK\"}", "none"), ("ui_find", "{\"q\":\"Да\"}", "none")]));
        assert!(!g.step([]));
    }
}
