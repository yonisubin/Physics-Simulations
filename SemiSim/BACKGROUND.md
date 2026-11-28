# SemiSim — Technical Background

This document explains the physics and numerical methods behind SemiSim, and why each piece of the project exists. It assumes undergraduate familiarity with electromagnetism, basic quantum mechanics, and linear algebra. Read it alongside `SemiSim_Specification.md`.

---

## 1. Purpose: Why Simulate Devices?

Every transistor in a CPU is a small piece of silicon whose behavior is determined by how electrons and holes move inside it. The terminal behavior engineers use — "the transistor turns on above 0.4 V" or "the diode conducts in one direction" — is a summary of internal physics that you can't see or measure directly.

Analytic models (the Shockley diode equation, the MOSFET square law) capture this physics only under simplifying assumptions: abrupt junctions, complete depletion, long channels, low injection. Real devices violate these assumptions, so industry uses **TCAD** (Technology Computer-Aided Design): numerical solvers that compute the electrostatic potential and carrier densities at every point inside a device.

SemiSim is a compact, educational TCAD tool. Its purpose is to:

1. **Make the invisible visible** — show bands bending, depletion regions widening, and channels forming as voltages change.
2. **Connect internal physics to terminal behavior** — every point on an I–V curve is linked to the device state that produced it.
3. **Show where analytic models work and where they fail** — by comparing simulation to textbook formulas.

In the context of the compiler → CPU → Verilog stack, this is the bottom layer: the physics that makes a logic gate switch.

---

## 2. Semiconductor Fundamentals

### 2.1 Energy bands

In a crystal, electron energy levels form **bands**. In a semiconductor, the highest filled band (the **valence band**, top edge $E_V$) is separated from the lowest empty band (the **conduction band**, bottom edge $E_C$) by a **band gap** $E_g = E_C - E_V$. For silicon, $E_g \approx 1.12$ eV at 300 K.

Current is carried by two species:

- **Electrons** in the conduction band, density $n$.
- **Holes** — missing electrons in the valence band, behaving as positive carriers — density $p$.

### 2.2 Intrinsic carriers

In pure silicon, thermal energy excites a small number of electrons across the gap, creating equal densities $n = p = n_i$. At 300 K, $n_i \approx 10^{10}\ \text{cm}^{-3}$ — tiny compared to the roughly $5 \times 10^{22}$ atoms/cm³. The **mass-action law** holds in equilibrium:

$$n p = n_i^2$$

### 2.3 Doping

Adding impurities changes the carrier balance:

- **Donors** (e.g. phosphorus), density $N_D$, contribute electrons → **n-type**, $n \approx N_D$.
- **Acceptors** (e.g. boron), density $N_A$, contribute holes → **p-type**, $p \approx N_A$.

Typical doping is $10^{15}$–$10^{20}\ \text{cm}^{-3}$. Because $np = n_i^2$, the minority carrier density is tiny: in n-type silicon with $N_D = 10^{17}$, $p \approx 10^{3}\ \text{cm}^{-3}$. Carrier densities in one device span **over 20 orders of magnitude** — a key numerical challenge (§6).

### 2.4 Fermi level and quasi-Fermi levels

In equilibrium, a single **Fermi level** $E_F$ describes occupancy everywhere, and it is **flat** across the whole device. With Boltzmann statistics:

$$n = n_i\, e^{(E_F - E_i)/kT}, \qquad p = n_i\, e^{(E_i - E_F)/kT}$$

where $E_i$ is the intrinsic level (near mid-gap).

Out of equilibrium (under bias), electrons and holes each have their own **quasi-Fermi level**, $E_{Fn}$ and $E_{Fp}$. Their separation measures how far the device is from equilibrium, and a *slope* in a quasi-Fermi level means current is flowing. Plotting quasi-Fermi levels is one of the most informative visualizations SemiSim provides.

### 2.5 Electrostatic potential

Define the electrostatic potential $\psi$ so that $E_i = -q\psi$ (up to a constant). Band edges move together with $\psi$: when $\psi$ varies in space, **bands bend**. Using quasi-Fermi potentials $\phi_n, \phi_p$ (with $E_{Fn} = -q\phi_n$):

$$n = n_i\, e^{(\psi - \phi_n)/V_T}, \qquad p = n_i\, e^{(\phi_p - \psi)/V_T}$$

where $V_T = kT/q \approx 25.85$ mV at 300 K is the **thermal voltage**. (This document writes $V_T$ for thermal voltage and $V_{th}$ for MOSFET threshold voltage.)

---

## 3. Carrier Transport: The Drift-Diffusion Model

### 3.1 Drift and diffusion

Carriers move by two mechanisms:

- **Drift** — acceleration by the electric field $\mathbf{E} = -\nabla\psi$, limited by scattering, giving average velocity $\mu \mathbf{E}$, where $\mu$ is the **mobility**.
- **Diffusion** — net flow from high to low concentration, proportional to the gradient, with **diffusivity** $D$.

$$\mathbf{J}_n = q\mu_n n \mathbf{E} + q D_n \nabla n, \qquad \mathbf{J}_p = q\mu_p p \mathbf{E} - q D_p \nabla p$$

The **Einstein relation** links them: $D = \mu V_T$.

Equivalently, current flows down the quasi-Fermi level gradient: $\mathbf{J}_n = -q\mu_n n \nabla\phi_n$. This is why a flat quasi-Fermi level means zero current.

### 3.2 Generation and recombination

Electron-hole pairs are created and destroyed. The net rate $R$ is positive when carriers exceed equilibrium ($np > n_i^2$) and negative otherwise. In indirect-gap silicon, the dominant mechanism is **Shockley–Read–Hall (SRH)** recombination through defect states:

$$R_{SRH} = \frac{np - n_i^2}{\tau_p (n + n_1) + \tau_n (p + p_1)}$$

where $\tau_n, \tau_p$ are carrier lifetimes and $n_1, p_1$ depend on the trap energy (equal to $n_i$ for a mid-gap trap).

### 3.3 Mobility

Mobility decreases with doping (more ionized impurities to scatter from) and saturates at high fields (carrier velocity approaches roughly $10^7$ cm/s). SemiSim includes:

- **Constant mobility** — simplest; good for validation.
- **Caughey–Thomas** doping dependence.
- **Velocity saturation** — essential for realistic short-channel MOSFET behavior.

### 3.4 The complete system

Three coupled nonlinear PDEs in three unknowns ($\psi$, $n$, $p$):

$$\nabla \cdot (\varepsilon \nabla \psi) = -q\,(p - n + N_D^+ - N_A^-) \quad \text{(Poisson)}$$

$$\nabla \cdot \mathbf{J}_n = qR, \qquad \nabla \cdot \mathbf{J}_p = -qR \quad \text{(continuity, steady state)}$$

Poisson's equation says charge bends the potential. The continuity equations say current is conserved except where carriers are generated or destroyed. The coupling — carriers set the potential, the potential drives carriers — is what makes the system interesting and hard.

---

## 4. Device Physics

### 4.1 The p-n junction

When p-type and n-type regions meet, electrons diffuse into the p side and holes into the n side, leaving behind uncompensated ionized dopants. This **depletion region** contains a strong electric field that opposes further diffusion. In equilibrium, drift and diffusion balance exactly.

The resulting **built-in potential** is:

$$V_{bi} = V_T \ln\!\left(\frac{N_A N_D}{n_i^2}\right)$$

Under the **depletion approximation** (no free carriers inside the depletion region, neutral outside), with applied voltage $V$:

$$W = \sqrt{\frac{2\varepsilon_s (V_{bi} - V)}{q} \cdot \frac{N_A + N_D}{N_A N_D}}$$

**Forward bias** ($V > 0$) lowers the barrier, and minority carriers are injected exponentially. **Reverse bias** widens the depletion region and leaves only a tiny leakage current. The ideal **Shockley diode equation** is:

$$I = I_s\left(e^{V/V_T} - 1\right)$$

Real diodes deviate: at low forward bias, recombination in the depletion region gives $I \propto e^{V/2V_T}$ (ideality factor 2); at high bias, high-level injection and series resistance bend the curve. SemiSim reproduces these effects because they emerge naturally from the full equations — a good demonstration of why simulation matters.

**What SemiSim shows:** bands bending across the junction; the depletion region widening under reverse bias; quasi-Fermi levels splitting under forward bias; drift and diffusion currents canceling at equilibrium.

### 4.2 The MOS capacitor

A metal (or polysilicon) gate, a thin insulating oxide (SiO₂), and a semiconductor substrate. For a p-type substrate, as gate voltage $V_G$ increases:

1. **Accumulation** ($V_G < V_{FB}$): holes pile up at the surface.
2. **Flat band** ($V_G = V_{FB}$): no band bending. $V_{FB}$ is set by the work-function difference and oxide charge.
3. **Depletion**: holes are pushed away, leaving negative acceptor ions; bands bend downward.
4. **Inversion** ($V_G > V_{th}$): the surface bends so far that electrons become the majority at the surface — an **inversion layer**.

Threshold is conventionally defined as the point where the surface potential reaches $2\phi_F$, where $\phi_F = V_T \ln(N_A/n_i)$:

$$V_{th} = V_{FB} + 2\phi_F + \frac{\sqrt{2\varepsilon_s q N_A (2\phi_F)}}{C_{ox}}, \qquad C_{ox} = \frac{\varepsilon_{ox}}{t_{ox}}$$

The **C–V curve** (capacitance vs. gate voltage) is the standard experimental fingerprint of a MOS structure: $C_{ox}$ in accumulation, dropping through depletion, and either recovering (low frequency) or staying low (high frequency) in inversion.

### 4.3 The MOSFET

Add n⁺ **source** and **drain** regions on either side of the MOS capacitor. When the gate inverts the surface, the inversion layer forms a conducting **channel** connecting source and drain.

- **Cutoff / subthreshold** ($V_{GS} < V_{th}$): tiny current, varying exponentially with $V_{GS}$. The **subthreshold slope** $S = V_T \ln 10\,(1 + C_d/C_{ox})$ is at least about 60 mV/decade at 300 K — a fundamental limit on how sharply a transistor can switch.
- **Linear region** (small $V_{DS}$): the channel acts as a gate-controlled resistor.
- **Saturation** ($V_{DS} > V_{GS} - V_{th}$): the channel **pinches off** near the drain, and current becomes roughly independent of $V_{DS}$.

The long-channel **square-law model**:

$$I_D = \mu_n C_{ox} \frac{W}{L}\left[(V_{GS} - V_{th})V_{DS} - \frac{V_{DS}^2}{2}\right] \quad \text{(linear)}$$

$$I_D = \frac{1}{2}\mu_n C_{ox} \frac{W}{L}(V_{GS} - V_{th})^2 \quad \text{(saturation)}$$

Short-channel effects — velocity saturation, drain-induced barrier lowering (DIBL), channel-length modulation — break this model. These appear naturally in a 2D simulation and are among the most compelling things SemiSim can show.

**What SemiSim shows:** the inversion channel forming as $V_{GS}$ crosses threshold; the channel thinning and pinching off near the drain as $V_{DS}$ grows; current streamlines; the barrier between source and channel being lowered by the gate (and, at short lengths, by the drain).

---

## 5. Why a MOSFET Is Hard to Simulate Analytically

The analytic models above assume the problem separates into 1D pieces: vertical (gate controls charge) and horizontal (charge carries current). This "gradual channel approximation" fails near the drain in saturation, at short channel lengths, and around the source/drain junctions, where the field is fully 2D. A 2D numerical solution handles all of this without special-case assumptions. That's the core motivation for Phase 4.

---

## 6. Numerical Methods

### 6.1 Why the equations are hard

- **Exponential nonlinearity.** $n$ and $p$ depend exponentially on $\psi$. A 1 V change in potential changes carrier density by a factor of about $e^{39}$.
- **Huge dynamic range.** Densities span $10^{0}$–$10^{20}\ \text{cm}^{-3}$ in one device.
- **Multiple length scales.** Depletion regions and inversion layers (nanometers) coexist with device dimensions (microns).
- **Stiff coupling.** Poisson's equation and the continuity equations interact strongly at high bias.

### 6.2 Normalization

All quantities are scaled to dimensionless form: potential by $V_T$, concentration by a reference (e.g. $n_i$ or the peak doping), and length by the **intrinsic Debye length** $L_D = \sqrt{\varepsilon V_T / (q n_i)}$. This keeps matrix entries of comparable magnitude and prevents ill-conditioning.

### 6.3 Finite-volume discretization

The device is divided into control volumes around mesh nodes. Integrating each PDE over a volume and applying the divergence theorem turns it into a flux balance: what flows in through the faces equals what is generated inside. This approach conserves current exactly at the discrete level, which is physically important.

### 6.4 Scharfetter–Gummel scheme

A naive central-difference discretization of the current fails badly: in regions with strong fields, it produces oscillating, even negative, carrier densities unless the mesh is impractically fine. The **Scharfetter–Gummel** scheme instead assumes the current and field are constant between adjacent nodes, solves the resulting 1D ODE exactly, and uses that exact solution as the flux. For electrons between nodes $i$ and $i+1$ with spacing $h$:

$$J_{n,\,i+\frac12} = \frac{q D_n}{h}\left[n_{i+1} B\!\left(\frac{\psi_{i+1} - \psi_i}{V_T}\right) - n_i B\!\left(\frac{\psi_i - \psi_{i+1}}{V_T}\right)\right]$$

using the Bernoulli function:

$$B(x) = \frac{x}{e^x - 1}$$

It reduces to pure diffusion when the field is small and to upwinded drift when the field is large — the right behavior in both limits. It's the foundational technique in semiconductor device simulation. $B(x)$ needs careful evaluation near $x = 0$ (where it is $0/0$) and for large $|x|$ (overflow).

### 6.5 Solving the nonlinear system

**Gummel iteration** (decoupled): solve Poisson for $\psi$ with carrier densities held fixed (using quasi-Fermi levels), then solve each continuity equation with $\psi$ fixed, and repeat. It's robust at low bias and cheap per iteration, but it converges slowly or not at all when coupling is strong.

**Newton–Raphson** (fully coupled): linearize all three equations together and solve one large Jacobian system per iteration. It converges quadratically near the solution but can diverge from a poor initial guess.

The practical strategy combines both: use Gummel to get close, then Newton to finish. Add **damping** (limit the potential update per iteration to a few $V_T$) and **bias continuation** (ramp voltages in small steps, using each solution as the next initial guess, and shrink the step automatically on failure).

### 6.6 Linear algebra

- 1D: each Newton step is a **block-tridiagonal** system, solvable in $O(N)$.
- 2D: the Jacobian is large and sparse. Sparse direct LU is reliable for moderate meshes; preconditioned Krylov methods (BiCGSTAB + ILU) scale better but can struggle with poor conditioning.

### 6.7 Meshing

Fine spacing is needed where quantities change rapidly: near junctions (on the order of the local Debye length) and at the oxide interface (where inversion layers are a few nanometers thick). Coarse spacing is fine in neutral bulk regions. A non-uniform, structured mesh refined by doping gradient gives the best accuracy per node.

### 6.8 Verification and validation

- **Verification** ("solving the equations right"): manufactured solutions confirm the discretization converges at the expected rate; conservation checks confirm currents sum to zero.
- **Validation** ("solving the right equations"): comparison against analytic theory in regimes where its assumptions hold, plus documenting *where* and *why* the simulation departs from theory.

The validation report is as important to the project's credibility as the visuals.

---

## 7. Silicon Parameters at 300 K

| Quantity | Symbol | Value |
|---|---|---|
| Band gap | $E_g$ | 1.12 eV |
| Intrinsic carrier density | $n_i$ | ≈ $1.0 \times 10^{10}\ \text{cm}^{-3}$ (values from 9.65×10⁹ to 1.5×10¹⁰ appear in the literature; document your choice) |
| Relative permittivity (Si) | $\varepsilon_r$ | 11.7 |
| Relative permittivity (SiO₂) | $\varepsilon_{ox}/\varepsilon_0$ | 3.9 |
| Thermal voltage | $V_T$ | 25.85 mV |
| Electron mobility (low doping) | $\mu_n$ | ≈ 1350–1400 cm²/V·s |
| Hole mobility (low doping) | $\mu_p$ | ≈ 450–480 cm²/V·s |
| Electron saturation velocity | $v_{sat}$ | ≈ $1 \times 10^7$ cm/s |
| Electron affinity | $\chi$ | 4.05 eV |

---

## 8. Glossary

| Term | Meaning |
|---|---|
| **Accumulation** | Majority carriers piled up at a surface by gate voltage |
| **Band bending** | Spatial variation of band edges caused by electrostatic potential |
| **Built-in potential** | Equilibrium potential difference across a p-n junction |
| **C–V curve** | Capacitance vs. gate voltage; fingerprint of a MOS structure |
| **Debye length** | Characteristic distance over which charge imbalance is screened |
| **Depletion region** | Zone emptied of free carriers, leaving fixed ionized dopants |
| **DIBL** | Drain-induced barrier lowering: the drain voltage reduces the source barrier in short-channel MOSFETs |
| **Ideality factor** | Fit parameter $n$ in $I \propto e^{V/nV_T}$; 1 for ideal diffusion current, 2 for depletion recombination |
| **Inversion** | Surface carrier type reversed by strong gate bias, forming a channel |
| **Pinch-off** | Disappearance of the inversion channel near the drain in saturation |
| **Quasi-Fermi level** | Separate Fermi levels for electrons and holes out of equilibrium |
| **Subthreshold slope** | Gate voltage needed to change subthreshold current by 10× |
| **TCAD** | Technology Computer-Aided Design: numerical device/process simulation |
| **Threshold voltage** | Gate voltage at which strong inversion begins |

---

## 9. References

**Device physics**
- S. M. Sze and K. K. Ng, *Physics of Semiconductor Devices*, 3rd ed., Wiley.
- R. F. Pierret, *Semiconductor Device Fundamentals*, Addison-Wesley.
- Y. Taur and T. H. Ning, *Fundamentals of Modern VLSI Devices*, Cambridge University Press.

**Numerical simulation**
- S. Selberherr, *Analysis and Simulation of Semiconductor Devices*, Springer. (The standard reference for drift-diffusion numerics.)
- D. Vasileska, S. M. Goodnick, G. Klimeck, *Computational Electronics: Semiclassical and Quantum Device Modeling and Simulation*, CRC Press.
- D. L. Scharfetter and H. K. Gummel, "Large-signal analysis of a silicon Read diode oscillator," *IEEE Transactions on Electron Devices*, 1969. (Origin of the Scharfetter–Gummel scheme.)
- H. K. Gummel, "A self-consistent iterative scheme for one-dimensional steady state transistor calculations," *IEEE Transactions on Electron Devices*, 1964.

**Open-source simulators for comparison**
- DEVSIM — open-source TCAD device simulator.
- Charon — open-source drift-diffusion simulator from Sandia National Laboratories.
