// Swarm life: free-moving cells that follow ONE shared rule set.
//
// Every cell, whatever its species, does exactly this each step (species only decide who is prey/predator:
// species k eats species k+1, so with three species it is a rock-paper-scissors ring):
//   * stick to nearby cells of its own species (cohesion), match their heading (alignment),
//     and keep a little personal space from every cell (separation)  -> cells group into swimming schools
//   * steer toward the nearest cell of the species it eats, away from the nearest cell that eats it
//   * eat a prey cell it touches: the prey is removed and the eater gains energy
//   * gain a little energy from the environment (less when crowded), spend a little to live
//   * split into two when it has enough energy, die when it has none
#pragma once
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <random>
#include <thread>
#include <vector>

struct SwarmParams {
    int K = 3;                   // species; k eats (k+1) mod K
    float world = 190.f;         // cubic world [0, world)^3 (drawn scaled to fill the aquarium)
    float R = 6.f;               // neighbor radius: cohesion, alignment, separation, crowding
    float huntR = 40.f;          // how far a cell senses the species it eats
    float fleeR = 12.f;          // how far a cell senses the species that eats it
    float sepR = 1.4f;           // personal space
    float eatR = 1.2f;           // contact distance for eating
    float wCoh = 0.0056f, wAli = 0.429f, wSep = 0.20f, wHunt = 0.07f, wFlee = 0.14f, wNoise = 0.05f, wWall = 0.06f;
    // direction-aware weights (multipliers; 1 = round schools). "Lat" = sideways to the cell's own heading, "Long" = along it.
    float cohLat = 1.83f, cohLong = 0.42f, sepLat = 0.21f, sepLong = 0.80f;  // found by search: long, thin schools aligned with their heading
    // body-plan rules: a cell infers where it is along its school (fraction of same-species neighbors AHEAD of it:
    // 0 = head, 1 = tail, ~0.5 = middle) and uses that for taper and for a traveling swimming wave
    float taper = 0.04f;           // extra sideways cohesion at head and tail (spindle shape)
    float stretch = 0.0285f;         // head cells are nudged forward and tail cells back (lengthens the body)
    float undulA = 0.f, undulPeriod = 40.f, undulWaves = 1.f;  // sideways wave: strength, period (steps), wavelengths per body
    float vmax = 0.45f;
    // exploration: sated cells ignore prey and roam; hungry cells hunt
    float wExplore = 0.10f;      // pull toward the cell's current roaming heading
    float huntBelow = 0.9f, huntRamp = 0.4f;  // hunt only when energy < huntBelow (fully hunting below huntBelow - huntRamp)
    float turnMin = 25.f, turnAlpha = 1.4f;   // roaming heading is held for a Pareto-distributed run: min length, tail exponent
    float hungerBoost = 0.8f;    // hungry cells sprint after prey up to (1 + hungerBoost) times harder
    float sprintR = 14.f, huntBoost = 1.6f, fleeBoost = 1.15f;  // speed multipliers: prey within sprintR / predator in sight
    float drag = 0.02f;
    float photo = 0.0010f, metab = 0.0012f, crowdCap = 60.f;  // energy from environment / upkeep / neighbors at which gain stops
    float eatGain = 0.9f, splitE = 1.6f, startE = 1.0f;
    int splitCrowd = 26;         // a cell only splits if fewer than this many cells are within R of it
    int maxCells = 60000;
    int minPop = 7000;           // below this many cells, a fresh school arrives from outside the world...
    int arriveEvery = 40;        // ...at most once per this many steps
};

struct Swarm {
    SwarmParams P;
    std::vector<float> x, y, z, vx, vy, vz, en;
    std::vector<uint8_t> sp, born;  // born: steps since split/birth
    std::vector<float> gx, gy, gz;  // roaming heading
    std::vector<uint16_t> turnIn;   // steps left on the current roaming heading
    std::vector<uint8_t> mode, since;  // mode: bit0 = hunting (prey close), bit1 = fleeing (predator in sight); since: steps since last meal
    int count[8] = {};
    int eaten = 0, splits = 0, starved = 0;
    long step_n = 0;
    std::mt19937 rng{std::random_device{}()};

    // grid scratch
    int G = 0;
    float cellSize = 6.f;
    std::vector<int> cellStart, order, cellOf;
    std::vector<float> nvx, nvy, nvz, nen;
    std::vector<int> eatTarget;
    std::vector<uint8_t> nbrN;  // neighbors within R, from the last think()

    size_t size() const { return x.size(); }

    float urand() { return (rng() & 0xFFFFFF) / 16777216.f; }
    float nrand() { return urand() + urand() + urand() - 1.5f; }  // roughly gaussian-ish, sd ~0.5

    void clear() {
        for (auto* v : {&x, &y, &z, &vx, &vy, &vz, &en}) v->clear();
        sp.clear(); born.clear(); mode.clear(); since.clear(); gx.clear(); gy.clear(); gz.clear(); turnIn.clear();
        step_n = 0; eaten = splits = starved = 0;
        recount();
    }

    void addCell(float px, float py, float pz, int species, float e, float ivx = 0, float ivy = 0, float ivz = 0) {
        x.push_back(px); y.push_back(py); z.push_back(pz);
        vx.push_back(ivx); vy.push_back(ivy); vz.push_back(ivz);
        en.push_back(e); sp.push_back((uint8_t)species); born.push_back(0); mode.push_back(0); since.push_back(255); gx.push_back(0); gy.push_back(0); gz.push_back(0); turnIn.push_back(0);
    }

    // a school: n cells of one species in a gaussian-ish ball, drifting together
    void addSchool(float cx, float cy, float cz, int species, int n, float spread) {
        float dvx = nrand() * 0.4f, dvy = nrand() * 0.4f, dvz = nrand() * 0.4f;
        for (int i = 0; i < n; ++i)
            addCell(clampW(cx + nrand() * spread), clampW(cy + nrand() * spread), clampW(cz + nrand() * spread), species,
                    P.startE * (0.7f + urand() * 0.6f), dvx, dvy, dvz);
    }
    float clampW(float v) const { return std::max(1.f, std::min(P.world - 1.f, v)); }

    void recount() {
        for (int k = 0; k < 8; ++k) count[k] = 0;
        for (uint8_t s : sp) ++count[s];
    }

    void seed(int schoolsPerSpecies, int cellsPerSchool) {
        clear();
        for (int k = 0; k < P.K; ++k)
            for (int s = 0; s < schoolsPerSpecies; ++s)
                addSchool(20 + urand() * (P.world - 40), 20 + urand() * (P.world - 40), 20 + urand() * (P.world - 40), k,
                          cellsPerSchool, 3.5f);
        recount();
    }

    void buildGrid() {
        cellSize = std::max(std::max(P.R, P.huntR), P.fleeR);
        G = std::max(1, (int)std::ceil(P.world / cellSize));
        const size_t n = size();
        cellOf.resize(n);
        cellStart.assign((size_t)G * G * G + 1, 0);
        for (size_t i = 0; i < n; ++i) {
            int cx = std::min(G - 1, std::max(0, (int)(x[i] / cellSize)));
            int cy = std::min(G - 1, std::max(0, (int)(y[i] / cellSize)));
            int cz = std::min(G - 1, std::max(0, (int)(z[i] / cellSize)));
            int c = (cz * G + cy) * G + cx;
            cellOf[i] = c;
            ++cellStart[c + 1];
        }
        for (size_t c = 0; c < (size_t)G * G * G; ++c) cellStart[c + 1] += cellStart[c];
        order.resize(n);
        std::vector<int> fill(cellStart.begin(), cellStart.end() - 1);
        for (size_t i = 0; i < n; ++i) order[fill[cellOf[i]]++] = (int)i;
    }

    void think(size_t i0, size_t i1, uint32_t seedMix) {
        const SwarmParams& p = P;
        const float R2 = p.R * p.R, H2 = std::max(p.huntR, p.fleeR) * std::max(p.huntR, p.fleeR), F2 = p.fleeR * p.fleeR, HH = p.huntR * p.huntR, sep2 = p.sepR * p.sepR, eat2 = p.eatR * p.eatR;
        uint32_t rs = seedMix * 2654435761u + (uint32_t)i0 * 97u + 1u;
        auto rnd = [&]() { rs ^= rs << 13; rs ^= rs >> 17; rs ^= rs << 5; return (rs & 0xFFFFFF) / 16777216.f - 0.5f; };
        for (size_t i = i0; i < i1; ++i) {
            const int s = sp[i];
            const int preyK = (s + 1) % p.K, predK = (s + p.K - 1) % p.K;
            const float px = x[i], py = y[i], pz = z[i];
            int cx = cellOf[i] % G, cy = (cellOf[i] / G) % G, cz = cellOf[i] / (G * G);
            float cohx = 0, cohy = 0, cohz = 0, alx = 0, aly = 0, alz = 0, sepx = 0, sepy = 0, sepz = 0;
            int same = 0, total = 0;
            float bestPrey = 1e30f, bpx = 0, bpy = 0, bpz = 0;
            int preyIdx = -1;
            float bestPred = 1e30f, qx = 0, qy = 0, qz = 0;
            // own heading (unit vector); zero when nearly stationary
            float hx = vx[i], hy = vy[i], hz = vz[i];
            const float hs = std::sqrt(hx * hx + hy * hy + hz * hz);
            if (hs > 0.05f) { hx /= hs; hy /= hs; hz /= hs; } else { hx = hy = hz = 0.f; }
            int ahead = 0;
            for (int dz = -1; dz <= 1; ++dz) {
                int gz = cz + dz; if (gz < 0 || gz >= G) continue;
                for (int dy = -1; dy <= 1; ++dy) {
                    int gy = cy + dy; if (gy < 0 || gy >= G) continue;
                    for (int dx = -1; dx <= 1; ++dx) {
                        int gx = cx + dx; if (gx < 0 || gx >= G) continue;
                        int c = (gz * G + gy) * G + gx;
                        for (int m = cellStart[c]; m < cellStart[c + 1]; ++m) {
                            int j = order[m];
                            if ((size_t)j == i) continue;
                            float ddx = x[j] - px, ddy = y[j] - py, ddz = z[j] - pz;
                            float d2 = ddx * ddx + ddy * ddy + ddz * ddz;
                            if (d2 > H2) continue;
                            int sj = sp[j];
                            if (d2 <= R2) {
                                ++total;
                                if (d2 < sep2 && d2 > 1e-6f) { float inv = 1.f / d2; sepx -= ddx * inv; sepy -= ddy * inv; sepz -= ddz * inv; }
                                if (sj == s) { cohx += ddx; cohy += ddy; cohz += ddz; alx += vx[j]; aly += vy[j]; alz += vz[j]; ++same; if (ddx * hx + ddy * hy + ddz * hz > 0.f) ++ahead; }
                            }
                            if (sj == s) continue;
                            if (sj == preyK) { if (d2 > HH) continue; if (d2 < bestPrey) { bestPrey = d2; bpx = ddx; bpy = ddy; bpz = ddz; preyIdx = j; } }
                            else if (sj == predK) { if (d2 <= F2 && d2 < bestPred) { bestPred = d2; qx = ddx; qy = ddy; qz = ddz; } }
                        }
                    }
                }
            }
            float ax = 0, ay = 0, az = 0;
            const float body = same >= 4 ? (float)ahead / same : 0.5f;     // 0 = head ... 1 = tail
            const float taperMul = 1.f + p.taper * (2.f * body - 1.f) * (2.f * body - 1.f);
            if (same) {
                float inv = 1.f / same;
                float cx = cohx * inv, cy = cohy * inv, cz = cohz * inv;   // offset to the school's center, as seen from here
                float lg = cx * hx + cy * hy + cz * hz;                    // part of it along my heading
                float lx = cx - lg * hx, ly = cy - lg * hy, lz = cz - lg * hz;  // part of it sideways
                ax += (lx * p.cohLat * taperMul + lg * hx * p.cohLong) * p.wCoh * 6.f;
                ay += (ly * p.cohLat * taperMul + lg * hy * p.cohLong) * p.wCoh * 6.f;
                az += (lz * p.cohLat * taperMul + lg * hz * p.cohLong) * p.wCoh * 6.f;
                ax += (alx * inv - vx[i]) * p.wAli; ay += (aly * inv - vy[i]) * p.wAli; az += (alz * inv - vz[i]) * p.wAli;
            }
            {
                float sl = sepx * hx + sepy * hy + sepz * hz;
                ax += ((sepx - sl * hx) * p.sepLat + sl * hx * p.sepLong) * p.wSep;
                ay += ((sepy - sl * hy) * p.sepLat + sl * hy * p.sepLong) * p.wSep;
                az += ((sepz - sl * hz) * p.sepLat + sl * hz * p.sepLong) * p.wSep;
            }
            if (p.stretch != 0.f && hs > 0.05f && same >= 4) {
                float f = p.stretch * (0.5f - body);   // head (body=0): +, tail (body=1): -
                ax += hx * f; ay += hy * f; az += hz * f;
            }
            if (p.undulA > 0.f && hs > 0.05f && same >= 4) {
                // sideways axis: horizontal and perpendicular to the heading (falls back to x when heading is vertical)
                float lxv = hz, lyv = 0.f, lzv = -hx;                       // cross(up=(0,1,0), h)
                float ln = std::sqrt(lxv * lxv + lzv * lzv);
                if (ln < 0.2f) { lxv = 0.f; lyv = hz; lzv = -hy; ln = std::sqrt(lyv * lyv + lzv * lzv) + 1e-6f; }
                lxv /= ln; lyv /= ln; lzv /= ln;
                float phase = 6.2831853f * ((float)step_n / p.undulPeriod - p.undulWaves * body);
                float w = p.undulA * std::sin(phase);
                ax += lxv * w; ay += lyv * w; az += lzv * w;
            }
            // hunger gate: only cells low on energy chase prey
            const float huntScale = std::max(0.f, std::min(1.f, (p.huntBelow - en[i]) / p.huntRamp));
            if (preyIdx >= 0) {
                float inv = 1.f / (std::sqrt(bestPrey) + 1e-4f) * huntScale;
                ax += bpx * inv * p.wHunt; ay += bpy * inv * p.wHunt; az += bpz * inv * p.wHunt;
            }
            // roaming: hold a random heading for a heavy-tailed run, then pick a new one
            if (turnIn[i] == 0) {
                float rx, ry, rz, r2;
                do { rx = rnd(); ry = rnd(); rz = rnd(); r2 = rx * rx + ry * ry + rz * rz; } while (r2 < 0.01f || r2 > 0.25f);
                float inv = 1.f / std::sqrt(r2);
                gx[i] = rx * inv; gy[i] = ry * inv; gz[i] = rz * inv;
                float u = rnd() + 0.5f; if (u < 0.001f) u = 0.001f;
                turnIn[i] = (uint16_t)std::min(3000.f, p.turnMin * std::pow(u, -1.f / p.turnAlpha));
            } else {
                --turnIn[i];
            }
            const float roam = p.wExplore * (1.f - 0.7f * huntScale);
            ax += gx[i] * roam; ay += gy[i] * roam; az += gz[i] * roam;
            if (bestPred < 1e29f) {
                float d = std::sqrt(bestPred) + 1e-4f, w = p.wFlee * std::max(0.f, 1.f - d / p.fleeR);
                ax -= qx / d * w; ay -= qy / d * w; az -= qz / d * w;
            }
            ax += rnd() * p.wNoise * 2.f; ay += rnd() * p.wNoise * 2.f; az += rnd() * p.wNoise * 2.f;
            const float margin = 8.f;  // soft walls
            if (px < margin) ax += p.wWall * (margin - px) / margin; else if (px > p.world - margin) ax -= p.wWall * (px - (p.world - margin)) / margin;
            if (py < margin) ay += p.wWall * (margin - py) / margin; else if (py > p.world - margin) ay -= p.wWall * (py - (p.world - margin)) / margin;
            if (pz < margin) az += p.wWall * (margin - pz) / margin; else if (pz > p.world - margin) az -= p.wWall * (pz - (p.world - margin)) / margin;

            float nx = vx[i] * (1.f - p.drag) + ax, ny = vy[i] * (1.f - p.drag) + ay, nz = vz[i] * (1.f - p.drag) + az;
            float sp2 = nx * nx + ny * ny + nz * nz;
            float vlim = p.vmax;
            if (preyIdx >= 0 && bestPrey < p.sprintR * p.sprintR) {
                float hunger = std::max(0.f, std::min(1.f, 1.f - en[i] / 1.5f));
                float boost = p.huntBoost * (1.f + p.hungerBoost * hunger);
                vlim = p.vmax * (1.f + (boost - 1.f) * huntScale);
            }
            if (bestPred < 1e29f) vlim = std::max(vlim, p.vmax * p.fleeBoost);
            if (sp2 > vlim * vlim) { float f = vlim / std::sqrt(sp2); nx *= f; ny *= f; nz *= f; }
            nvx[i] = nx; nvy[i] = ny; nvz[i] = nz;
            mode[i] = (uint8_t)(((preyIdx >= 0 && bestPrey < p.sprintR * p.sprintR && huntScale > 0.3f) ? 1 : 0) | ((bestPred < 1e29f) ? 2 : 0) | (huntScale < 0.3f ? 4 : 0));

            float e = en[i] + p.photo * std::max(0.f, 1.f - total / p.crowdCap) - p.metab;
            nen[i] = e;
            nbrN[i] = (uint8_t)std::min(255, total);
            eatTarget[i] = (preyIdx >= 0 && bestPrey < eat2) ? preyIdx : -1;
        }
    }

    void step() {
        const size_t n = size();
        if (n == 0) return;
        ++step_n;
        buildGrid();
        mode.resize(n);
        gx.resize(n); gy.resize(n); gz.resize(n); turnIn.resize(n);
        nbrN.resize(n);
        nvx.resize(n); nvy.resize(n); nvz.resize(n); nen.resize(n); eatTarget.assign(n, -1);
        static const unsigned hw = std::max(2u, std::thread::hardware_concurrency());
        const unsigned T = std::min<unsigned>(std::max(1u, hw / 2), (unsigned)std::max<size_t>(1, n / 2000));
        {
            std::vector<std::thread> th;
            for (unsigned t = 1; t < T; ++t) th.emplace_back([this, t, T, n] { think(n * t / T, n * (t + 1) / T, (uint32_t)step_n * 7919u + t); });
            think(0, n / T, (uint32_t)step_n * 7919u);
            for (auto& t : th) t.join();
        }
        // move
        for (size_t i = 0; i < n; ++i) {
            vx[i] = nvx[i]; vy[i] = nvy[i]; vz[i] = nvz[i];
            x[i] += vx[i]; y[i] += vy[i]; z[i] += vz[i];
            if (x[i] < 0) { x[i] = 0; vx[i] = -vx[i]; } else if (x[i] > P.world) { x[i] = P.world; vx[i] = -vx[i]; }
            if (y[i] < 0) { y[i] = 0; vy[i] = -vy[i]; } else if (y[i] > P.world) { y[i] = P.world; vy[i] = -vy[i]; }
            if (z[i] < 0) { z[i] = 0; vz[i] = -vz[i]; } else if (z[i] > P.world) { z[i] = P.world; vz[i] = -vz[i]; }
            en[i] = nen[i];
            if (born[i] < 255) ++born[i];
            if (since[i] < 255) ++since[i];
        }
        // eating (a prey can be eaten once; first eater wins)
        std::vector<uint8_t> dead(n, 0);
        eaten = 0;
        for (size_t i = 0; i < n; ++i) {
            int j = eatTarget[i];
            if (j >= 0 && !dead[j]) { dead[j] = 1; en[i] += P.eatGain; since[i] = 0; ++eaten; }
        }
        // starvation
        starved = 0;
        for (size_t i = 0; i < n; ++i) if (!dead[i] && en[i] <= 0.f) { dead[i] = 1; ++starved; }
        // splitting
        splits = 0;
        size_t alive = 0;
        for (size_t i = 0; i < n; ++i) alive += !dead[i];
        const size_t cap = (size_t)P.maxCells;
        std::vector<size_t> splitters;
        // compact
        size_t w = 0;
        for (size_t i = 0; i < n; ++i) {
            if (dead[i]) continue;
            if (w != i) { x[w] = x[i]; y[w] = y[i]; z[w] = z[i]; vx[w] = vx[i]; vy[w] = vy[i]; vz[w] = vz[i]; en[w] = en[i]; sp[w] = sp[i]; born[w] = born[i]; mode[w] = mode[i]; since[w] = since[i]; nbrN[w] = nbrN[i]; gx[w] = gx[i]; gy[w] = gy[i]; gz[w] = gz[i]; turnIn[w] = turnIn[i]; }
            ++w;
        }
        // splitters indices are pre-compaction; recompute via energy on compacted arrays instead
        splitters.clear();
        for (size_t i = 0; i < w && w + splitters.size() < cap; ++i) if (en[i] >= P.splitE && nbrN[i] < P.splitCrowd) splitters.push_back(i);
        for (auto* v : {&x, &y, &z, &vx, &vy, &vz, &en}) v->resize(w);
        sp.resize(w); born.resize(w); mode.resize(w); since.resize(w); gx.resize(w); gy.resize(w); gz.resize(w); turnIn.resize(w);
        for (size_t i : splitters) {
            en[i] *= 0.5f;
            addCell(clampW(x[i] + nrand() * 0.8f), clampW(y[i] + nrand() * 0.8f), clampW(z[i] + nrand() * 0.8f), sp[i], en[i], vx[i], vy[i], vz[i]);
            born.back() = 0;
            ++splits;
        }
        recount();
        // immigration: a species that went extinct, or a population that fell too low, is topped up by a fresh school
        for (int k = 0; k < P.K; ++k)
            if (count[k] == 0 && size() > 0)
                addSchool(20 + urand() * (P.world - 40), 20 + urand() * (P.world - 40), 20 + urand() * (P.world - 40), k, 100, 3.5f);
        if ((int)size() < P.minPop && step_n % P.arriveEvery == 0)
            addSchool(20 + urand() * (P.world - 40), 20 + urand() * (P.world - 40), 20 + urand() * (P.world - 40), (int)(rng() % P.K), 100, 3.5f);
        recount();
    }
};
