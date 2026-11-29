# How SemiSim solves the drift-diffusion equations

This write-up explains the numerical engine in `crates/semisim-core`. The physics is covered in [BACKGROUND.md](../BACKGROUND.md); here the focus is on the decisions that make a stiff, exponentially nonlinear PDE system solvable, accurate and *trustworthy* in a browser.

## 1. Equations and unknowns

Steady state, in normalized units:

    ∇·(ε_r ∇ψ) = −(p − n + C)          Poisson
    ∇·J_n = R,  ∇·J_p = −R              continuity
    n = exp(ψ − φ_n),  p = exp(φ_p − ψ)  Boltzmann statistics

The unknowns are **(ψ, φ_n, φ_p)** at every node: the potential and the two quasi-Fermi potentials. Carrier densities computed from them are positive by construction, whatever the Newton update. The densities themselves span more than 20 orders of magnitude, but their logarithms are well behaved.

**Scaling (FR-7).** Potentials are measured in kT/q, densities in n_i and lengths in the intrinsic Debye length L_D = √(ε kT / q² n_i) ≈ 41 µm. With this choice Poisson's equation has no prefactor at all, and every quantity in the solver is O(1)–O(10¹⁰) instead of O(10⁻¹⁹)–O(10²⁰).

## 2. Box-method discretization

Both 1D and 2D devices are stored as one generic **finite-volume graph**: every node has a control volume (its semiconductor part is tracked separately), and every edge has coupling coefficients face/length. Oxide is a Poisson-only region with a different permittivity, and void cells are simply absent. A single assembly routine therefore serves the diode, the MOS capacitor and the 2D MOSFET. Integrating each equation over a box and applying the divergence theorem gives flux balances, so current is conserved exactly at the discrete level. The validation checks this (V-13: 10⁻¹⁴).

## 3. Scharfetter–Gummel fluxes

A central difference for J = qμnE + qD∇n oscillates, and even produces negative densities, unless the mesh is much finer than kT/qE. Scharfetter and Gummel instead assume constant current and field along an edge, solve the resulting ODE exactly, and use that as the flux:

    J_n = (μ/h) [ n_b B(Δψ) − n_a B(−Δψ) ],   B(x) = x / (eˣ − 1)

It reduces to diffusion when Δψ → 0 and to upwinded drift when |Δψ| ≫ 1.

**Bernoulli function.** It is evaluated with a Taylor series for |x| < 10⁻², with `expm1` in the mid range, and with asymptotic forms for |x| > 40. Its derivative uses the same branches. Unit tests cover |x| from 10⁻¹² to 10³ and check that the branches join.

**Cancellation-free form.** In a neutral region the bracket above is a difference of two numbers ~10⁹ times larger than the result. Substituting the Boltzmann relations gives an algebraically identical form with no subtraction:

    J_n = −(μ/h) B(Δψ) n_b expm1(φ_n,b − φ_n,a)

## 4. Representing the quasi-Fermi potentials

The cancellation-free flux was not enough. Even with exact flux arithmetic, the *stored* φ values limit accuracy: under −1 V reverse bias φ_p ≈ −39 kT/q, so its ulp is ≈ 7 × 10⁻¹⁵. The majority-hole conductance times that ulp was a residual floor comparable to the 10⁻⁸ A/cm² leakage current, and current continuity stalled at 10⁻³.

The fix is a two-part representation, **φ = reference + increment**:
- Newton updates only the increment, and the large changes are folded into the reference after each big step.
- Edge differences are formed as (r_b − r_a) + (δ_b − δ_a), which is exact by Sterbenz's lemma.

The tiny majority-carrier quasi-Fermi drops (~10⁻¹⁰ kT/q per edge) are then resolved far below ulp(φ), and continuity holds to 10⁻¹⁴ at every bias.

## 5. Nonlinear solution

- **Newton–Raphson (fully coupled).** The analytic Jacobian is assembled per edge and checked against finite differences in the unit tests. Unknowns are interleaved per node, so the 1D Jacobian is block-tridiagonal.
- **Damping.** When the largest update m exceeds 1 kT/q, the whole update is scaled by (1 + ln m)/m. Scaling component-wise was tried first and failed badly in the MOSFET: it distorts the linear oxide potential and the ψ/φ consistency, and Newton diverged after a drain step. Scaling the whole vector preserves the direction and leaves the quadratic convergence intact near the solution. Bank–Rose line search is available as an option.
- **Polishing.** After convergence, up to two extra iterations remove round-off-level residuals. In 2D they reuse the last LU factorization (chord steps), so they cost almost nothing.
- **Gummel iteration.** Decoupled: nonlinear Poisson with φ frozen, then linear SG continuity solves with linearized recombination. It is available as a method and used as a fallback when Newton fails.
- **Equilibrium** needs only the nonlinear Poisson solve: with φ = 0 every SG flux and R vanish exactly.
- **Bias continuation.** Large voltage changes are split into steps of at most 0.25 V. The step is halved on failure and doubled after easy solves.

**Velocity saturation.** The driving force is the edge-projected electric field, with |F| smoothed below ~100 V/cm. The quasi-Fermi-gradient driving force was tried first and abandoned. For minority carriers, ∇φ can be enormous where the density is negligible; the mobility collapses there and φ becomes undetermined. The β = 1 hole model also has a kink at F = 0 that stalls Newton.

## 6. Linear algebra

- **1D:** an allocation-free block-tridiagonal LU (block Thomas) with 3×3 pivoted diagonal blocks in stack arrays. A 925-node Newton step takes about 0.2 ms.
- **2D:** faer's sparse LU with COLAMD ordering. The symbolic factorization is cached against a fingerprint of the sparsity pattern, and rows are equilibrated by their max-abs entry. ILU(0)-preconditioned BiCGSTAB is available for large meshes.
- **Determinism (NFR-8):** single-threaded, fixed assembly order, so outputs are bit-identical. A test checks this.

## 7. Meshes

Axes are graded from *features* (junctions, the oxide interface, junction depth) with spacing growing linearly away from each feature and capped at h_max. The starting spacing at a junction is a fraction of the local extrinsic Debye length; at the Si/SiO₂ interface it is 0.05–0.2 nm to resolve the inversion layer. Breakpoints (contact edges, gate edges, the interface) are always nodes. Uniform subdivision gives exactly nested meshes for convergence studies.

## 8. Verification and validation

- **Manufactured solutions:** prescribe smooth ψ, φ_n, φ_p, derive the sources analytically, integrate them over control volumes with 3-point Gauss, solve, and measure the error. All three unknowns converge at second order on uniform meshes and on geometrically graded ones.
- **Validation against analytic theory:** V-1 … V-13, in [validation/report/report.md](../validation/report/report.md), including where and why the simulation departs from textbook formulas.

## 9. Post-processing

- **Terminal currents:** total edge current out of each contact's nodes. Recombination in the contact box cancels between the two carriers, so the sum over contacts is exactly −Σ(interior residuals).
- **Capacitance (FR-19):** the linearized Poisson equation, with the gate potential perturbed by one kT/q, is solved once. For LF both carriers respond; for HF, in the quasi-static approximation, only the majority carriers do. This matches a finite difference of the charge to 10⁻⁵.
- **Node fields:** averages of the adjacent edge quantities per direction. Drift and diffusion components are split exactly on each edge (the diffusion part is μΔn/h, and drift is the rest).
