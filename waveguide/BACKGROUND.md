# Waveguide Lab — Physics Background (Accessible Version)

This document explains the physics behind the project assuming you know the basics of waves: wavelength, frequency, superposition, interference, beats, and standing waves on a string. Everything else is built up from there.

---

## 1. The big picture

An **optical waveguide** is a strip or strand of transparent material that traps light and carries it along, like a pipe for light. Optical fiber is the most famous example; the chips inside modern telecom equipment are covered in tiny flat versions.

This project builds two programs:

- **The mode solver** answers: *what patterns of light can travel down this waveguide without changing shape?*
- **The beam propagator (BPM)** answers: *if I shine light into this structure, what actually happens to it as it travels?*

The goal is to make the two programs agree on something non-obvious, such as how far light travels before it jumps from one waveguide to its neighbour. That agreement is the proof that the physics and the code are right.

---

## 2. Light in a material

Light is a wave. In a vacuum it travels at speed $c$. In a material it slows down to

$$
v = \frac{c}{n},
$$

where $n$ is the **refractive index**: about 1.0 for air, 1.33 for water, and about 1.45 for glass.

The frequency of the light doesn't change when it enters glass, so a slower speed means a **shorter wavelength**: $\lambda = \lambda_0 / n$, where $\lambda_0$ is the vacuum wavelength. Throughout the project we use the wavenumber

$$
k_0 = \frac{2\pi}{\lambda_0},
$$

which is "how many radians of phase per micrometre" in vacuum. In a material with index $n$, the phase builds up faster, at $k_0 n$ per micrometre.

Telecom light has $\lambda_0 = 1.55$ µm, so that is the wavelength used in all the examples.

---

## 3. Why light stays inside a waveguide

### The ray picture: total internal reflection

A waveguide has a **core** with a slightly higher index than the surrounding **cladding**. For example, the core might be 1.46 and the cladding 1.45.

When light inside the core hits the boundary at a shallow enough angle, it can't escape. It reflects completely and bounces back in. This is **total internal reflection**, the same effect that makes the surface of a swimming pool look like a mirror when you look up at it from underwater at a steep angle. The light zig-zags down the core, bouncing off the walls.

### The wave picture: only certain patterns survive

The ray picture is incomplete. Light is a wave, and waves bouncing back and forth across the core **interfere with themselves**. For most bounce angles, the reflected waves cancel each other out. Only at certain special angles do the waves line up and reinforce. These surviving patterns are the **modes** of the waveguide.

This is exactly like a guitar string. A string can't vibrate in any shape it likes: only its fundamental and harmonics fit neatly between the fixed ends. A waveguide works the same way across its width. It only allows certain cross-section shapes:

- The **fundamental mode** has a single smooth hump, brightest in the middle of the core.
- **Higher modes** have more humps with zero points in between, like the string's second and third harmonics.

Each mode keeps its shape as it travels. That is what makes a mode useful: put light in a mode and it arrives at the other end looking the same.

### The evanescent tail

Here's one important difference from a guitar string. The light doesn't stop dead at the core boundary. A little of it leaks into the cladding and fades away exponentially over a short distance. This fading part is called the **evanescent field**. It carries no energy away by itself, but it matters a great deal: when two waveguides are close together, their evanescent tails overlap and light can leak from one to the other (Section 8).

---

## 4. Describing a mode with numbers

Each mode travels down the guide at its own speed. We describe that speed with the **effective index** $n_\text{eff}$: the mode behaves as if it were travelling through a uniform material of index $n_\text{eff}$. Equivalently, its phase advances along the guide at the rate

$$
\beta = k_0\, n_\text{eff},
$$

called the **propagation constant**.

A mode lives partly in the core and partly in the cladding, so its effective index lands in between:

$$
n_\text{clad} < n_\text{eff} < n_\text{core}.
$$

A mode concentrated tightly in the core has $n_\text{eff}$ close to $n_\text{core}$. A mode that spills heavily into the cladding has $n_\text{eff}$ close to $n_\text{clad}$. If $n_\text{eff}$ would drop below $n_\text{clad}$, the mode isn't trapped any more and the light escapes. That boundary is called **cutoff**.

### How many modes are there?

A wider core or a bigger index difference fits more modes, just as a longer string has more harmonics within a given range of frequencies. Engineers capture this in a single number, the **V-number**. For a flat (slab) waveguide of thickness $d$:

$$
V = k_0 \frac{d}{2} \sqrt{n_\text{core}^2 - n_\text{clad}^2}.
$$

If $V < \pi/2$, only the fundamental mode fits: the guide is **single-mode**. Most real devices are designed to be single-mode, because light in one mode behaves predictably.

---

## 5. The equation behind it all

You've seen the wave equation. For light in a material of index $n$, it reads

$$
\nabla^2 E = \frac{n^2}{c^2} \frac{\partial^2 E}{\partial t^2},
$$

where $E$ is the electric field. Strictly speaking light is described by Maxwell's equations, and the field has a direction (polarization). When the index difference between core and cladding is small, as in all of this project's examples, the polarization effects are tiny and this simple scalar wave equation works very well.

We only care about one frequency $\omega$ at a time, so we write the field as a spatial pattern times a steady oscillation, $E(\mathbf{r})\,e^{-i\omega t}$. The time derivative then just pulls down a factor of $-\omega^2$, and the wave equation becomes the **Helmholtz equation**:

$$
\nabla^2 E + k_0^2\, n^2(\mathbf{r})\, E = 0.
$$

This is the one equation the whole project solves. The only twist compared with a textbook problem is that $n$ changes from place to place: it is higher in the core and lower in the cladding.

---

## 6. The mode solver

### Turning modes into a maths problem

A mode keeps its cross-section shape and just picks up phase as it travels. So we guess a solution of the form

$$
E(x, y, z) = \psi(x, y)\; e^{i\beta z},
$$

where $\psi(x,y)$ is the cross-section shape and $e^{i\beta z}$ is the phase building up along the guide. Substituting into the Helmholtz equation gives

$$
\frac{\partial^2 \psi}{\partial x^2} + \frac{\partial^2 \psi}{\partial y^2} + k_0^2\, n^2(x,y)\, \psi = \beta^2 \psi.
$$

This has the same structure as the standing-wave problem for a string: *find the special shapes $\psi$ that fit, and the special numbers $\beta$ that go with them.* Only certain combinations work. Mathematicians call the shapes **eigenfunctions** and the numbers **eigenvalues**.

### Solving it on a computer

We chop the cross-section into a fine grid of points and store the value of $\psi$ at each one. A second derivative becomes a simple difference between neighbouring points:

$$
\frac{\partial^2 \psi}{\partial x^2} \approx \frac{\psi_{\text{left}} - 2\psi_{\text{here}} + \psi_{\text{right}}}{h^2},
$$

where $h$ is the grid spacing. Writing this out for every grid point turns the equation into a big matrix equation. Finding the modes becomes finding the eigenvalues of a matrix, which is something SciPy does very efficiently.

The computer returns many eigenvalues. Most of them are artefacts of the finite grid box. We keep only the ones with $n_\text{eff}$ between $n_\text{clad}$ and $n_\text{core}$: the genuinely trapped modes.

### Checking the answer

For a flat slab waveguide, the modes can be worked out with pen and paper by fitting a cosine inside the core to decaying exponentials outside, and matching them smoothly at the boundaries. This gives an exact answer to compare against. As the grid gets finer, the computer's answer should approach the exact one, with the error shrinking roughly as $h^2$: halve the grid spacing, quarter the error. Showing that on a plot is strong evidence the solver is correct.

Round optical fibers can be checked the same way, with Bessel functions (the circular cousins of sines and cosines) taking the place of cosines.

---

## 7. The beam propagator (BPM)

### Why another program?

The mode solver only works when the waveguide looks the same all the way along. Interesting devices don't: two guides that come together and separate again, a guide that widens and splits, a guide that curves. For these, we need to follow the light step by step as it travels.

### Stripping off the fast wiggle

Light at 1.55 µm oscillates through a full cycle of phase every micrometre or so. Tracking that directly would need tiny steps. But the *shape* of the beam changes much more slowly, over tens or hundreds of micrometres.

So we split the field into a fast carrier wave and a slowly changing **envelope** $A$:

$$
E(x, z) = A(x, z)\; e^{i k_0 n_\text{ref} z},
$$

where $n_\text{ref}$ is a reference index chosen close to the mode's effective index. This is the same idea as amplitude modulation in radio: the carrier wiggles fast while the envelope carries the slowly changing information. Assuming the envelope changes slowly lets us simplify the Helmholtz equation into a step-by-step update rule for $A$:

$$
\frac{\partial A}{\partial z} = \frac{i}{2 k_0 n_\text{ref}} \left[ \frac{\partial^2 A}{\partial x^2} + k_0^2 \left(n^2 - n_\text{ref}^2\right) A \right].
$$

This is called the **paraxial** approximation, meaning the light travels nearly parallel to the guide.

### What each step does

Each small step forward in $z$ combines two effects:

1. **Spreading (diffraction).** The $\partial^2 A / \partial x^2$ term makes a narrow beam spread out sideways, just as a wave passing through a narrow slit fans out.
2. **Focusing by the index.** The $n^2 - n_\text{ref}^2$ term speeds up the phase where the index is high and slows it down where it is low. This bends the light back toward the core, much like a lens.

In a waveguide mode these two effects balance exactly, which is why a mode doesn't change shape.

### Two ways to take a step

- **Split-step Fourier.** Handle spreading in the frequency domain (via a Fourier transform, where it becomes a simple multiplication), then handle the index in real space, and alternate. It is simple and elegant.
- **Crank–Nicolson.** Use the grid-difference approach from the mode solver and solve a small linear system each step. It is very stable and handles sharp edges well.

Implementing both and checking that they agree is a good test of each.

### Handling the edges

The simulation window has to end somewhere. Light that reaches the edge would bounce back and interfere with everything, like echoes in a room. To prevent this, the edges are made **absorbing**, so outgoing light disappears as if it had travelled off to infinity. Testing that very little light reflects from the edges is part of the validation.

### A quick sanity check

Launch the solved fundamental mode into a straight guide and let the BPM run. If everything is right, the shape should stay exactly the same as it travels. Only its phase should change. If the shape wobbles, something is wrong.

---

## 8. The directional coupler: light jumping between guides

This is the headline result of the project, and it uses an idea you already know: **beats**.

### Two guides, two shared modes

Put two identical waveguides side by side, a few micrometres apart. Because their evanescent tails overlap, they no longer behave as two separate guides. Together they support two shared modes:

- an **even mode**, where both guides glow in phase (both humps positive);
- an **odd mode**, where they glow out of phase (one hump positive, one negative).

These two modes travel at very slightly different speeds, so they have slightly different propagation constants $\beta_\text{even}$ and $\beta_\text{odd}$.

### Beating

Light launched into the left guide alone is an equal mix of the even and odd modes. On the left side they add; on the right side they cancel.

As the light travels, the two modes slowly drift out of step, exactly like two tuning forks at slightly different frequencies producing beats. After a certain distance, they have drifted half a cycle apart. Now they cancel on the left and add on the right: **all of the light has moved to the other guide.** Keep going and it moves back. The light sloshes from side to side.

The distance for one complete transfer is the **coupling length**:

$$
L_c = \frac{\pi}{\beta_\text{even} - \beta_\text{odd}}.
$$

The power in the second guide follows a smooth back-and-forth pattern:

$$
P_2(z) = \sin^2\!\left( \frac{\pi z}{2 L_c} \right).
$$

### Why this is the key test

The two programs reach $L_c$ in completely different ways:

- The **mode solver** looks at a single cross-section, finds $\beta_\text{even}$ and $\beta_\text{odd}$, and *predicts* $L_c$ from the formula.
- The **BPM** knows nothing about supermodes. It just launches light and watches where it goes, and you *measure* $L_c$ from the sloshing.

If the prediction and the measurement agree, both programs, and the physics connecting them, are right.

### Extra observations

- Moving the guides further apart makes the tails overlap less, so the transfer gets slower. $L_c$ grows roughly **exponentially** with the gap.
- If the two guides are not identical, the light never transfers fully. Complete transfer needs the guides to be matched in speed. This is the principle behind wavelength filters.

---

## 9. MMI splitters: interference with many modes

A **multimode interference (MMI)** splitter is a short, wide section of waveguide that supports many modes at once. Light enters from a narrow guide and excites a whole set of modes in the wide section.

Each mode travels at its own speed, so their relative phases constantly change and the light forms a complicated interference pattern. But the speeds are related in a neat way, so at particular distances all the modes come back into step. At those points the input beam **reappears**, sometimes as one copy and sometimes as two or more side-by-side copies. This is called **self-imaging**, a relative of the Talbot effect from diffraction gratings.

Placing two output guides where the beam has split into two equal copies gives a **1×2 splitter**: half the light goes each way. The length where this happens can be predicted from the mode solver and confirmed with the BPM. The interference pattern is also beautiful to look at, which makes it ideal for the video.

---

## 10. Bends: why curved guides leak

When a waveguide curves, the light on the outside of the bend has further to travel than the light on the inside, so it has to go faster to keep up. Far enough out, it would need to travel faster than the cladding allows, and it can't. At that point the light breaks away and radiates off, like water flung off the outside of a spinning wheel.

The tighter the bend, the closer that breakaway point is to the core, and the more light escapes. Bend loss grows **very steeply** as the radius shrinks, roughly exponentially. A neat trick lets us simulate this: a curved guide behaves like a *straight* guide whose index increases slightly toward the outer side. So we can reuse the existing tools unchanged.

---

## 11. Measuring results: overlap

To find out how much light ends up in a particular output mode, we compare the beam's shape with the mode's shape. This works like finding a Fourier coefficient: multiply the two shapes together and add up the result. The normalized overlap

$$
\eta = \frac{\left| \int A\, \psi^* \, dx \right|^2}{\int |A|^2 dx \; \int |\psi|^2 dx}
$$

is a number between 0 and 1. A value of 1 means the beam looks exactly like the mode and all the light couples in. A value of 0.5 means half of it does. From this we compute the practical device numbers:

- **Loss:** how much light is lost overall, in decibels.
- **Imbalance:** how evenly a splitter divides the light between its outputs.

---

## 12. What this model can't do

Every simulation makes simplifications. Knowing where they break is part of understanding the physics.

| Simplification | What it means | When it breaks down |
|---|---|---|
| Ignore polarization | Treat light's electric field as a single number, not a direction | When core and cladding indices are very different, e.g. silicon chips |
| Paraxial (nearly parallel) | Assume light travels almost straight along the guide | Sharp bends, or branches that split at wide angles |
| One-way | Only follow light travelling forward | Mirrors, abrupt ends, or anything that reflects light back |
| No absorption | Assume the glass is perfectly transparent | Lossy materials, metals, or amplifiers |
| One wavelength at a time | Simulate a single colour | Short pulses, which contain many colours at once |

Each of these has a known fix, and several are listed as stretch goals in the specification.

---

## 13. Further reading

- E. Hecht, *Optics*, Pearson. A friendly next step from introductory waves: refraction, total internal reflection, interference, and an introduction to fibers.
- B. E. A. Saleh and M. C. Teich, *Fundamentals of Photonics*, Wiley. The chapters on guided-wave optics and fiber optics cover everything in this document in more depth.
- K. Okamoto, *Fundamentals of Optical Waveguides*, Academic Press. The standard reference once you want the full mathematics.
