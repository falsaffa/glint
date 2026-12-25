//! A range should hold as many values as it says, however few there are to go on.

use glint_analysis::made_up::{Kind, holds};

#[test]
fn a_range_holds_what_it_says() {
    for (confidence, charts) in [(90, 4000), (95, 4000), (99, 4000)] {
        for count in [4, 10, 30, 90, 365] {
            let held = 100.0 * holds(Kind::Ordinary, count, confidence, charts);
            let wanted = f64::from(confidence);
            assert!((held - wanted).abs() <= 2.0, "{count} values at {confidence}%: held {held:.1}%");
        }
    }
}
