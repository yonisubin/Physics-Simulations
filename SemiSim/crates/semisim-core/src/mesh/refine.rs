//! Automatic mesh grading (FR-11).
//!
//! An axis is built from *breakpoints* (positions that must be nodes, e.g. the
//! oxide interface or a contact edge) and *features* (positions that need fine
//! spacing, e.g. metallurgical junctions). Target spacing grows linearly with
//! distance from the nearest feature (≈ geometric grading) and is capped by
//! `h_max`.

#[derive(Clone, Copy, Debug)]
pub struct Feature {
    /// Position [um].
    pub pos: f64,
    /// Spacing at the feature [um].
    pub h_min: f64,
}

/// Target spacing at `x`.
fn target(x: f64, features: &[Feature], h_max: f64, growth: f64) -> f64 {
    let mut h = h_max;
    for f in features {
        h = h.min(f.h_min + (growth - 1.0) * (x - f.pos).abs());
    }
    h.max(1e-9)
}

/// Graded axis covering `[breaks.first, breaks.last]` (breakpoints must be sorted).
/// `growth` is the maximum ratio between neighbouring intervals (e.g. 1.2).
pub fn graded_axis(breaks: &[f64], features: &[Feature], h_max: f64, growth: f64) -> Vec<f64> {
    assert!(breaks.len() >= 2);
    let mut out = vec![breaks[0]];
    for w in breaks.windows(2) {
        let (a, b) = (w[0], w[1]);
        if b - a <= 0.0 {
            continue;
        }
        // March from a; also march from b backwards and take the finer of the two,
        // so that features at either end of the segment are honoured.
        let mut pts = vec![a];
        let mut x = a;
        loop {
            let h = target(x, features, h_max, growth);
            let h = h.min(target(x + 0.5 * h, features, h_max, growth));
            if x + 1.5 * h >= b {
                break;
            }
            x += h;
            pts.push(x);
        }
        pts.push(b);
        // Smooth the final interval: re-distribute the last two steps evenly.
        let k = pts.len();
        if k >= 3 {
            let lo = pts[k - 3];
            pts[k - 2] = 0.5 * (lo + b);
        }
        out.extend_from_slice(&pts[1..]);
    }
    out
}

/// Refine an axis uniformly by an integer-ish factor (used by the mesh
/// convergence test V-12): every interval is split into `factor` pieces.
pub fn subdivide(axis: &[f64], factor: usize) -> Vec<f64> {
    if factor <= 1 {
        return axis.to_vec();
    }
    let mut out = Vec::with_capacity((axis.len() - 1) * factor + 1);
    for w in axis.windows(2) {
        for k in 0..factor {
            out.push(w[0] + (w[1] - w[0]) * k as f64 / factor as f64);
        }
    }
    out.push(*axis.last().unwrap());
    out
}

/// Extrinsic Debye length [um] for doping `n` [cm^-3] in silicon-like material.
pub fn debye_um(eps: f64, vt: f64, n: f64) -> f64 {
    (eps * vt / (crate::constants::Q * n.max(1.0))).sqrt() * 1e4
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn graded_axis_hits_breakpoints_and_is_monotone() {
        let ax = graded_axis(
            &[0.0, 0.3, 2.0],
            &[Feature {
                pos: 1.0,
                h_min: 0.001,
            }],
            0.05,
            1.2,
        );
        assert_eq!(ax[0], 0.0);
        assert!(ax.contains(&0.3));
        assert_eq!(*ax.last().unwrap(), 2.0);
        for w in ax.windows(2) {
            assert!(w[1] > w[0]);
        }
        // Fine near the feature
        let near = ax
            .windows(2)
            .filter(|w| (w[0] - 1.0).abs() < 0.002)
            .map(|w| w[1] - w[0])
            .fold(1.0, f64::min);
        assert!(near < 0.002, "spacing near feature {near}");
        // Neighbouring ratio bounded
        for w in ax.windows(3) {
            let r = (w[2] - w[1]) / (w[1] - w[0]);
            assert!(r < 2.2 && r > 1.0 / 2.2, "ratio {r}");
        }
    }

    #[test]
    fn subdivide_doubles() {
        let a = vec![0.0, 1.0, 3.0];
        assert_eq!(subdivide(&a, 2), vec![0.0, 0.5, 1.0, 2.0, 3.0]);
    }
}
