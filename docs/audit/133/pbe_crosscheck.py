# Brief 133 cross-check against an independent implementation: EURAC pybuildingenergy 2.4.0 (BSD-3-Clause),
# pybuildingenergy/source/utils.py, Temp_calculation_of_ground, lines 4486-4579 of the 2.4.0 wheel. The expressions
# below are copied from that function (numpy replaced by math), with its fixed choices made parameters so the formula
# forms can be compared on the same inputs as ground.ts:
#   - pybuildingenergy fixes delta = 3.2 m (line 4527) and the lag b_tl = 1 month, a_tl = 0 (lines 4550-4551);
#     ISO 13370 Annex H computes delta from the soil and beta from delta and d_t. Both are run here.
#   - pybuildingenergy's d_t = w + lambda (R_f + R_se) (line 4491) leaves out R_si; ISO 13370 6.7.2 has
#     d_t = w + lambda (R_si + R_f + R_se). The formula comparison passes the ISO d_t; the difference is reported.
# Run: python3 -I docs/audit/133/pbe_crosscheck.py
from math import log, pi, sqrt, cos

def pbe_U(lam, B, dt):  # lines 4493-4503
    if dt < B:
        return 2 * lam / (pi * B + dt) * log(pi * B / dt + 1)
    return lam / (0.457 * B + dt)

def pbe_Hpi(A, lam, dt, delta):  # lines 4528-4540
    return A * lam / dt * sqrt(2 / ((1 + delta / dt) ** 2 + 1))

def pbe_Hpe(P, lam, dt, delta):  # lines 4542-4547
    return 0.37 * P * lam * log(delta / dt + 1)

def pbe_monthly(A, P, U, Hpe, mean_e, amp_e, theta_i, tau, b_tl, psi=0.0):  # lines 4548-4575, internal amplitude 0
    Hs = A * U + P * psi
    phi, tvi = [], []
    for month in range(12):
        f = Hs * (theta_i - mean_e) + Hpe * amp_e * cos(2 * pi * (month + 1 - tau - b_tl) / 12)
        phi.append(f)
        tvi.append(theta_i - (f - P * psi * (theta_i - mean_e)) / (A * U))
    return phi, tvi

Rsi, Rse = 0.17, 0.04
lam, rc = 1.5, 3.0e6
A, P, w = 200.0, 60.0, 0.3
B = A / (0.5 * P)
delta_iso = sqrt(3.15e7 * lam / (pi * rc))
for name, Rf in (("case1", 0.1), ("case2", 5.0)):
    dt = w + lam * (Rsi + Rf + Rse)
    dt_pbe = w + lam * (Rf + Rse)
    print(name, "U", repr(pbe_U(lam, B, dt)), "U_with_pbe_dt", repr(pbe_U(lam, B, dt_pbe)))
dt = w + lam * (Rsi + 0.1 + Rse)
U = pbe_U(lam, B, dt)
Hpi = pbe_Hpi(A, lam, dt, delta_iso)
Hpe = pbe_Hpe(P, lam, dt, delta_iso)
beta = 1.5 - 0.42 * log(delta_iso / (dt + 1))
print("case4 Hpi", repr(Hpi), "Hpe", repr(Hpe))
phi, tvi = pbe_monthly(A, P, U, Hpe, 10.0, 6.0, 20.0, 1, beta)
print("case4 phiJan", repr(phi[0]), "tviJan", repr(tvi[0]))
print("case4 phi", [round(x, 6) for x in phi])
print("case4 tvi", [round(x, 6) for x in tvi])
# with pybuildingenergy's own fixed delta 3.2 m and lag 1 month, for the record
Hpe32 = pbe_Hpe(P, lam, dt, 3.2)
phi32, tvi32 = pbe_monthly(A, P, U, Hpe32, 10.0, 6.0, 20.0, 1, 1)
print("pbe_fixed Hpi", repr(pbe_Hpi(A, lam, dt, 3.2)), "Hpe", repr(Hpe32), "phiJan", repr(phi32[0]), "tviJan", repr(tvi32[0]))
