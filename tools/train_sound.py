#!/usr/bin/env python3
"""Fit the learned voices used by g3.sound (impact and footstep).

Generates modal-impact targets (inharmonic decaying partials + a shaped
noise burst, the recipe for struck wood/metal), then fits a factored
linear model by ridge regression — classical ML, solved in closed form:

    y = sum_i [ Es_i(psi) * sin_i + Ec_i(psi) * cos_i ]
        + En(psi) * noise + Ed(psi)

where psi is a 14-term polynomial basis over normalized age u,
material and base frequency, and sin_i/cos_i/noise are the per-sample
oscillator inputs. Each partial gets its own learned envelope — the
same structure a modal synth uses, but with envelopes *learned from
data* rather than hand-tuned. The strength parameter factors out
entirely (the model predicts the unscaled sound; the voice multiplies
by amp).

The inputs are exactly what the Goose renderer computes per sample.
Writes src/g3/sound_neural.goose with the coefficients as const arrays.

    python3 tools/train_sound.py            # needs numpy
"""

import sys
import numpy as np

FS = 22050          # training rate; inputs are continuous-time so any rate works
NMODAL = 4
MODAL = np.array([1.0, 2.76, 5.40, 8.93])
# Footstep partials: a compact inharmonic set for the damped shoe/floor
# thud — must match SOUND_NEURAL_MODAL_STEP in sound.goose.
FOOT_MODAL = np.array([1.0, 1.98, 3.36, 5.07])
# Fixed partial phases: random phases would be unlearnable — the model's
# quadrature coefficients are functions of (u, mat, freq) only, so any
# per-example phase randomness averages them to zero.
PART_PHI = np.array([0.0, 0.9, 1.7, 2.6])
PSI = 20            # envelope basis size — must match sound.goose
EXAMPLES = 512
RIDGE = 1e-4
SEED = 20240607
# Coefficients per model: NMODAL sine/cosine envelopes + noise + const.
MODEL_STRIDE = NMODAL * 2 * PSI + 2 * PSI

# Envelope basis over (u, mat, f01): polynomial terms the decays need.
# Must match the psi[] fill in sound_neural_run, term for term.
def psi_matrix(u, mat, f01):
    m = mat[:, None] if mat.ndim else mat
    cols = [
        np.ones_like(u), u, u * u, u**3, u**4, u**5,
        mat, mat * u, mat * u * u, mat * u**3, mat * u**4,
        mat * mat, mat * mat * u, mat * mat * u * u,
        f01, f01 * u, f01 * u * u, f01 * mat, f01 * mat * u, f01 * f01,
    ]
    return np.stack(cols, axis=1)


def make_example(rng):
    """One random impact: returns inputs dict and unscaled target.

    The target is a small physical model rather than tuned constants:
    a contact impulse excites each mode with amplitude ~ r^-p (stiffer,
    metal-like materials flatten the spectrum), each mode rings down at
    a material- and frequency-dependent rate in absolute seconds
    (constant-Q style: higher partials and higher pitch decay faster),
    and the contact crunch is a noise burst whose length and brightness
    follow the same stiffness axis.
    """
    strength = rng.uniform(0.3, 1.0)
    freq = rng.uniform(100.0, 1200.0)
    mat = rng.uniform(0.0, 1.0)
    dur = rng.uniform(0.25, 0.9)
    f01 = freq / 1000.0
    n = int(dur * FS)
    t = np.arange(n, dtype=np.float64) / FS
    u = t / dur

    y = np.zeros(n)
    # Excitation rolloff exponent: wood (mat=0) is steep, metal flat.
    p = 1.3 - 0.9 * mat
    for i, r in enumerate(MODAL):
        # Modal decay rate in 1/s: material loss plus damping that grows
        # with modal ratio and base frequency.
        rate = (1.2 + 2.8 * mat) * (1.0 + 0.30 * (r - 1.0)) * (0.65 + 0.70 * f01)
        phi = PART_PHI[i]
        y += (r ** (-p)) * np.exp(-rate * t) * np.cos(2.0 * np.pi * freq * r * t + phi)
    y *= 1.4
    # The noise input IS the noise source: the target shapes the same
    # sequence the network sees. Stiff contacts are short and bright.
    nz = rng.uniform(-1.0, 1.0, n)
    crunch = (0.12 + 0.55 * mat) * (0.5 + 0.8 * f01) * nz * np.exp(-(6.0 + 12.0 * mat) * t)
    y += crunch

    # Unscaled target: the voice multiplies the model output by amp
    # (= 0.9 * strength), which restores the strength scaling exactly.

    parts = np.empty((n, NMODAL, 2))
    for i, r in enumerate(MODAL):
        ph = 2.0 * np.pi * freq * r * t
        parts[:, i, 0] = np.sin(ph)
        parts[:, i, 1] = np.cos(ph)
    inp = {
        "u": u, "mat": np.full(n, mat), "f01": np.full(n, freq / 1000.0),
        "parts": parts, "noise": nz,
    }
    return inp, y.astype(np.float32)


def make_footstep_example(rng):
    """One random footstep: inputs dict and unscaled target.

    The heel-strike click is NOT in the target — the preset layers a
    short deterministic noise voice for it. What the model learns is the
    damped shoe/floor thud (four inharmonic partials, decay rates in
    absolute seconds growing with material stiffness and modal ratio)
    plus the banded sole scuff, which is duller and longer on soft
    surfaces. `mat` is the surface parameter: 0 carpet, 1 tile.
    """
    freq = rng.uniform(50.0, 240.0)
    mat = rng.uniform(0.0, 1.0)
    dur = rng.uniform(0.15, 0.35)
    f01 = freq / 1000.0
    n = int(dur * FS)
    t = np.arange(n, dtype=np.float64) / FS
    u = t / dur

    y = np.zeros(n)
    # Excitation rolloff: soft surfaces kill the upper partials.
    p = 1.2 - 0.8 * mat
    for i, r in enumerate(FOOT_MODAL):
        rate = (9.0 + 13.0 * mat) * (1.0 + 0.30 * (r - 1.0)) * (0.7 + 2.4 * f01)
        phi = PART_PHI[i]
        y += (r ** (-p)) * np.exp(-rate * t) * np.cos(2.0 * np.pi * freq * r * t + phi)
    y *= 1.3
    # Sole scuff: same white-noise input the network sees, shaped by a
    # learned envelope — longer and duller when mat is low.
    nz = rng.uniform(-1.0, 1.0, n)
    y += (0.10 + 0.40 * mat) * (0.5 + 2.0 * f01) * nz * np.exp(-(4.0 + 9.0 * mat) * t)

    parts = np.empty((n, NMODAL, 2))
    for i, r in enumerate(FOOT_MODAL):
        ph = 2.0 * np.pi * freq * r * t
        parts[:, i, 0] = np.sin(ph)
        parts[:, i, 1] = np.cos(ph)
    inp = {
        "u": u, "mat": np.full(n, mat), "f01": np.full(n, f01),
        "parts": parts, "noise": nz,
    }
    return inp, y.astype(np.float32)


def design(inp):
    """(N, ncoef) design matrix: psi_j outer each oscillator input."""
    psi = psi_matrix(inp["u"], inp["mat"], inp["f01"]).astype(np.float32)
    n = psi.shape[0]
    ncoef = NMODAL * 2 * PSI + 2 * PSI
    D = np.empty((n, ncoef), dtype=np.float32)
    col = 0
    for i in range(NMODAL):
        for s in range(2):
            D[:, col:col + PSI] = psi * inp["parts"][:, i, s:s + 1]
            col += PSI
    D[:, col:col + PSI] = psi * inp["noise"][:, None]
    col += PSI
    D[:, col:col + PSI] = psi
    return D


def predict(coef, inp):
    psi = psi_matrix(inp["u"], inp["mat"], inp["f01"]).astype(np.float32)
    y = np.zeros(psi.shape[0], dtype=np.float32)
    col = 0
    for i in range(NMODAL):
        for s in range(2):
            y += (psi @ coef[col:col + PSI]) * inp["parts"][:, i, s]
            col += PSI
    y += (psi @ coef[col:col + PSI]) * inp["noise"]
    col += PSI
    y += psi @ coef[col:col + PSI]
    return y


def fit(make_example, label):
    """Ridge-fit one model; returns coefficients and prints fresh MSE."""
    rng = np.random.default_rng(SEED)
    ncoef = MODEL_STRIDE
    G = np.zeros((ncoef, ncoef), dtype=np.float64)
    c = np.zeros(ncoef, dtype=np.float64)
    for k in range(EXAMPLES):
        inp, y = make_example(rng)
        D = design(inp).astype(np.float64)
        G += D.T @ D
        c += D.T @ y.astype(np.float64)
        if (k + 1) % 128 == 0:
            print(f"{label}: examples {k + 1}/{EXAMPLES}", flush=True)

    lam = RIDGE * np.trace(G) / ncoef
    coef = np.linalg.solve(G + lam * np.eye(ncoef), c)

    # Fit on fresh examples.
    mses = []
    for _ in range(8):
        inp, y = make_example(rng)
        pr = predict(coef, inp)
        mses.append(float(np.mean((pr - y) ** 2)))
    inp, y = make_example(np.random.default_rng(SEED + 999))
    pred = predict(coef, inp)
    print(f"{label}: fresh mse {np.mean(mses):.6f}  "
          f"target var {float(np.mean(y * y)):.4f}  "
          f"target peak {np.abs(y).max():.3f}  pred peak {np.abs(pred).max():.3f}")
    return coef


def main():
    coef_impact = fit(make_example, "impact")
    coef_step = fit(make_footstep_example, "footstep")
    write_goose(coef_impact, coef_step)
    print("wrote src/g3/sound_neural.goose")


def fmt_row(vals):
    return ", ".join(f"{v:.6e}" for v in vals)


def write_goose(coef_impact, coef_step):
    lines = [
        "// Learned impact-model coefficients for SOUND_KIND_NEURAL.",
        "// Generated by tools/train_sound.py — do not edit by hand; rerun the",
        "// trainer to change the model. Layout: two models back to back,",
        "// each MODEL_STRIDE = NMODAL*2*PSI + 2*PSI coefficients — for each",
        "// modal partial, PSI coefficients for its sine and cosine inputs,",
        "// then PSI coefficients for the noise input and PSI for the",
        "// constant term. Model 0 (offset 0) is the impact voice; model 1",
        "// (offset MODEL_STRIDE) is the footstep voice with the FOOT_MODAL",
        "// partial ratios. PSI / NMODAL live in sound.goose.",
        "",
        "namespace g3;",
        "",
        "const SOUND_NEURAL_COEF = [",
    ]
    lines.append("    " + fmt_row(coef_impact) + ",")
    lines.append("    " + fmt_row(coef_step) + ",")
    lines += [
        "];",
        "",
    ]
    with open("src/g3/sound_neural.goose", "w") as f:
        f.write("\n".join(lines))


if __name__ == "__main__":
    try:
        import numpy  # noqa: F401
    except ImportError:
        sys.exit("numpy required: python3 -m venv /tmp/sndml && /tmp/sndml/bin/pip install numpy")
    main()
