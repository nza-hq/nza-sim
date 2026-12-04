# Brief 133 hand calculation, ISO 13370:2017, written independently of ground.ts
from math import log, pi, sqrt, atan, exp, cos
Rsi, Rse = 0.17, 0.04
def U(lam, B, dt):
    return (2*lam/(pi*B+dt))*log(pi*B/dt+1) if dt < B else lam/(0.457*B+dt)
lam, rc = 1.5, 3.0e6
# case 1
A, P, w, Rf = 200.0, 60.0, 0.3, 0.1
B = A/(0.5*P); dt = w + lam*(Rsi+Rf+Rse); u1 = U(lam,B,dt)
print("case1 B", repr(B), "dt", repr(dt), "U", repr(u1))
# case 2
Rf2 = 5.0; dt2 = w + lam*(Rsi+Rf2+Rse); u2 = U(lam,B,dt2)
print("case2 dt", repr(dt2), "U", repr(u2), "branch dt>=B", dt2 >= B)
# case 3
A3, P3, Rf3 = 2400.0, 200.0, 1.0
B3 = A3/(0.5*P3); dt3 = w + lam*(Rsi+Rf3+Rse); u30 = U(lam,B3,dt3)
Rn, dn, D = 1.0, 0.05, 1.0
dp = lam*(Rn - dn/lam)
psi = -lam/pi*(log(D/dt3+1) - log(D/(dt3+dp)+1))
u3 = u30 + 2*psi/B3
print("case3 B", repr(B3), "dt", repr(dt3), "U0", repr(u30), "dprime", repr(dp), "psi", repr(psi), "U", repr(u3))
# case 4 periodic on case 1
delta = sqrt(3.15e7*lam/(pi*rc))
Hpi = A*(lam/delta)*sqrt(2/((1+dt/delta)**2+1))
Hpe = 0.37*P*lam*log(delta/dt+1)
alpha = 1.5 - 12/(2*pi)*atan(dt/(dt+delta))
beta = 1.5 - 0.42*log(delta/(dt+1))
Hg = u1*A
mean, amp, tau, ti = 10.0, 6.0, 1, 20.0
phi1 = Hg*(ti-mean) + Hpe*amp*cos(2*pi*(1-tau-beta)/12)
tvi1 = mean - Hpe/Hg*amp*cos(2*pi*(1-tau-beta)/12)
print("case4 delta", repr(delta), "Hpi", repr(Hpi), "Hpe", repr(Hpe), "alpha", repr(alpha), "beta", repr(beta), "Hg", repr(Hg), "phiJan", repr(phi1), "tviJan", repr(tvi1))
# case 3 periodic with horizontal edge insulation
delta = sqrt(3.15e7*lam/(pi*rc))
Hpe3 = 0.37*P3*lam*((1-exp(-D/delta))*log(delta/(dt3+dp)+1) + exp(-D/delta)*log(delta/dt3+1))
print("case3 Hpe", repr(Hpe3))
# case 5 suspended
h, Uw, eps, v, fw, Rg, Uf_deck_R = 0.3, 1.5, 0.003, 4.0, 0.05, 0.0, None
Uf = 1.0
Rdeck = 1/Uf - 2*Rsi
dg = w + lam*(Rsi+Rg+Rse)
Ug = (2*lam/(pi*B+dg))*log(pi*B/dg+1)
Ux = 2*h*Uw/B + 1450*eps*v*fw/B
U5 = 1/(1/Uf + 1/(Ug+Ux))
print("case5 Rdeck", repr(Rdeck), "dg", repr(dg), "Ug", repr(Ug), "Ux", repr(Ux), "U", repr(U5))
