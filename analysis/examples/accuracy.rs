//! Measures how many new values a range holds, on made-up charts. Run it with
//! `make analysis-accuracy`.

use glint_analysis::made_up::{KINDS, holds};

fn main() {
    let charts = std::env::args().nth(1).and_then(|n| n.parse().ok()).unwrap_or(2000);
    println!("How often the next value is in the range, on {charts} made-up charts of each kind.");
    for confidence in [90, 95, 99] {
        println!("\nA range that should hold {confidence}%:\n");
        print!("{:<12}", "Values");
        for count in [3, 4, 5, 10, 30, 90, 365] {
            print!("{count:>7}");
        }
        println!();
        for kind in KINDS {
            print!("{:<12}", format!("{kind:?}"));
            for count in [3, 4, 5, 10, 30, 90, 365] {
                print!("{:>6.1}%", 100.0 * holds(kind, count, confidence, charts));
            }
            println!();
        }
    }
}
