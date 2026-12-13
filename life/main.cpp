// 3D Game of Life - C++17, Win32 + OpenGL 1.x (no external dependencies)
//
// Cell colors (based on the active rule):
//   GREEN   newly born this generation
//   BLUE    alive and survives next generation (neighbor count in survive set)
//   RED     alive but dies next generation: overcrowded (too many neighbors)
//   PURPLE  alive but dies next generation: lonely (too few neighbors)
//   YELLOW  ghost outline: dead cell that will be born next generation
//
// Controls: see kHelp below (also shown in the window title).
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#include <GL/gl.h>

#include <algorithm>
#include <atomic>
#include <mutex>
#include <thread>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <random>
#include <sstream>
#include <string>
#include <vector>

#include "swarm.h"

#ifdef _MSC_VER
#pragma comment(lib, "opengl32.lib")
#pragma comment(lib, "gdi32.lib")
#pragma comment(lib, "user32.lib")
#endif

namespace {

#ifndef GOL_N
#define GOL_N 160
#endif
constexpr int N = GOL_N;  // grid is N x N x N

constexpr uint32_t bits(int lo, int hi) {
    uint32_t m = 0;
    for (int i = lo; i <= hi; ++i) m |= 1u << i;
    return m;
}

struct Rule {
    const char* name;
    uint32_t survive;  // bit n set => alive cell with n neighbors survives
    uint32_t birth;    // bit n set => dead cell with n neighbors is born
    int states;        // "Generations" rule: 2 = classic; >2 => cells that fail to survive decay through states-2 fading stages
    float density;     // initial random fill density
    int seedSize;      // side of central cube (at N=40; scaled with N) that gets seeded
};

// Rule sets from Bays' original 3D Life work plus well-known multi-state ("Generations")
// 3D rules, which grow and decay far more organically than 2-state rules.
const Rule kRules[] = {
    {"Pyroclastic: S4-7 B6-8 /10 states", bits(4, 7), bits(6, 8), 10, 0.35f, 10},
    {"Builder: S2,6,9 B4,6,8-9 /10 states", bits(2, 2) | bits(6, 6) | bits(9, 9), bits(4, 4) | bits(6, 6) | bits(8, 9), 10, 0.25f, 10},
    {"Slow decay: S13-26 B10-26 /3 states", bits(13, 26), bits(10, 26), 3, 0.35f, 10},
    {"Crystal growth: S0-6 B1,3", bits(0, 6), bits(1, 1) | bits(3, 3), 2, 0.35f, 4},
    {"Bays 4555: S4 B5", bits(4, 4), bits(5, 5), 2, 0.20f, 14},
};
constexpr int kNumRules = sizeof(kRules) / sizeof(kRules[0]);

const char* kHelp =
    "Space pause | N step | R reseed | C clear | 1-9 preset | Up/Down speed | W wrap | F11 fullscreen | Q/Esc quit | A auto-reseed | G ghosts | T translucent | drag=rotate right-drag=draw wheel=zoom";

struct Life {
    // state: 0 = dead, 1 = alive, 2..states-1 = dying (fading out)
    std::vector<uint8_t> state = std::vector<uint8_t>(N * N * N, 0);
    std::vector<uint8_t> age = std::vector<uint8_t>(N * N * N, 0);   // generations alive (1 = newborn)
    std::vector<uint8_t> nbr = std::vector<uint8_t>(N * N * N, 0);   // live neighbors of current state
    std::vector<uint8_t> prevAlive = std::vector<uint8_t>(N * N * N, 0);  // was alive before last step (for death animation)
    int rule = 0;
    bool wrap = false;
    bool autoReseed = true;
    int generation = 0;
    int population = 0;
    int lastPop = -1, stillCount = 0;
    std::mt19937 rng{std::random_device{}()};

    static int idx(int x, int y, int z) { return (z * N + y) * N + x; }

    // Scatter from live cells: cost is proportional to population, not grid volume.
    void countNeighbors() {
        population = 0;
        std::fill(nbr.begin(), nbr.end(), 0);
        for (int z = 0; z < N; ++z)
            for (int y = 0; y < N; ++y)
                for (int x = 0; x < N; ++x) {
                    if (state[idx(x, y, z)] != 1) continue;
                    ++population;
                    for (int dz = -1; dz <= 1; ++dz)
                        for (int dy = -1; dy <= 1; ++dy)
                            for (int dx = -1; dx <= 1; ++dx) {
                                if (!dx && !dy && !dz) continue;
                                int nx = x + dx, ny = y + dy, nz = z + dz;
                                if (wrap) {
                                    nx = (nx + N) % N;
                                    ny = (ny + N) % N;
                                    nz = (nz + N) % N;
                                } else if (nx < 0 || ny < 0 || nz < 0 || nx >= N || ny >= N || nz >= N) {
                                    continue;
                                }
                                ++nbr[idx(nx, ny, nz)];
                            }
                }
    }

    void clear() {
        std::fill(state.begin(), state.end(), 0);
        std::fill(age.begin(), age.end(), 0);
        std::fill(prevAlive.begin(), prevAlive.end(), 0);
        generation = 0;
        lastPop = -1;
        stillCount = 0;
        countNeighbors();
    }

    void seed() {
        clear();
        const Rule& r = kRules[rule];
        std::uniform_real_distribution<float> d(0.f, 1.f);
        int side = r.seedSize * N / 40;
        int lo = (N - side) / 2, hi = lo + side;
        for (int z = lo; z < hi; ++z)
            for (int y = lo; y < hi; ++y)
                for (int x = lo; x < hi; ++x)
                    if (d(rng) < r.density) {
                        state[idx(x, y, z)] = 1;
                        age[idx(x, y, z)] = 2;  // seeded cells start as "established"
                    }
        countNeighbors();
    }

    void step() {
        const Rule& r = kRules[rule];
        for (int i = 0; i < N * N * N; ++i) {
            int s = state[i], ns;
            prevAlive[i] = s == 1;
            if (s == 0) ns = (r.birth >> nbr[i]) & 1;
            else if (s == 1) ns = ((r.survive >> nbr[i]) & 1) ? 1 : (r.states > 2 ? 2 : 0);
            else ns = (s + 1 < r.states) ? s + 1 : 0;
            if (ns == 1) age[i] = s == 1 ? (uint8_t)std::min(255, age[i] + 1) : 1;
            else age[i] = 0;
            state[i] = (uint8_t)ns;
        }
        ++generation;
        countNeighbors();
        stillCount = (population == lastPop) ? stillCount + 1 : 0;
        lastPop = population;
        if (population == 0 || (autoReseed && stillCount >= 40)) seed();  // extinct or settled: start over
    }
};

// ---- multi-species ecosystem ("organisms that eat each other") ----
//
// K species in a cycle: species k hunts species k+1 (and is hunted by k-1).
//  - Empty cell: the species with the most neighbors (in its birth set) is born there.
//  - Living cell: dies unless its own-species neighbor count is in the survive set
//    (cohesion keeps bodies blobby), or it has prey next to it and enough kin (feeding).
//  - A cell with >= eatT predator neighbors is eaten: it converts to the predator's species.
// Extinct species are re-introduced as a small colony ("immigration") so the food web persists.

constexpr int MAXK = 5;

struct EcoPreset {
    const char* name;
    int K;
    int reach;      // species k hunts the next `reach` species in the cycle
    uint32_t survive, birth;
    int eatT;       // predator neighbors needed to eat a cell
    int fedMin;     // kin neighbors a cell needs to survive while adjacent to prey
    int crowd;      // cells with more than this many living neighbors (any species) starve: carrying capacity
    float density;  // seed density (random mix of species)
    int seedSize;   // seed cube side at N=40 (scaled with N)
    // --- organism extensions (all default off) ---
    uint32_t needsPrey = 0;  // bit k: species k can only be born next to prey, and starves without it
    int grace = 0;           // generations a needsPrey cell survives without prey adjacent
    bool differentiate = false;  // render cell types (membrane vs core) from local neighborhood
    // --- Larger-than-Life style sensing (R > 0 replaces the 26-neighbor rules above) ---
    // Each cell counts same-species cells in the (2R+1)^3 cube around it, as a fraction of the cube.
    int R = 0;
    float d1 = 0, d2 = 0;  // alive cell survives if own-species density is in [d1, d2]
    float b1 = 0, b2 = 0;  // empty cell is born as a species if that species' density is in [b1, b2]
    float eatD = 0;        // alive cell is eaten if predator-species density >= eatD
    float update = 1.f;    // fraction of cells that update each step (<1 = asynchronous; breaks flicker)
};

struct Eco {
    EcoPreset P{};
    std::vector<uint8_t> sp, age, flash, prev, tot, nsp, nage, hunger, nhunger;
    std::vector<uint8_t> cnt[MAXK];
    std::vector<uint16_t> box[MAXK];  // (2R+1)^3 cube counts per species (R > 0 only)
    std::vector<uint8_t> bs1, bs2;
    std::vector<uint16_t> bacc;
    bool wrap = false, autoReseed = true;
    int generation = 0, population = 0, lastPop = -1, stillCount = 0, eaten = 0;
    int pop[MAXK] = {};
    uint32_t rs = 2463534242u;
    std::mt19937 rng{std::random_device{}()};

    Eco() {
        size_t n = (size_t)N * N * N;
        for (auto* v : {&sp, &age, &flash, &prev, &tot, &nsp, &nage, &hunger, &nhunger}) v->assign(n, 0);
        for (auto& c : cnt) c.assign(n, 0);
    }
    static int idx(int x, int y, int z) { return (z * N + y) * N + x; }
    uint32_t rnd() { rs ^= rs << 13; rs ^= rs >> 17; rs ^= rs << 5; return rs; }

    void recount() {
        std::fill(tot.begin(), tot.end(), 0);
        for (int k = 0; k < P.K; ++k) std::fill(cnt[k].begin(), cnt[k].end(), 0);
        population = 0;
        for (int k = 0; k < MAXK; ++k) pop[k] = 0;
        for (int z = 0; z < N; ++z)
            for (int y = 0; y < N; ++y)
                for (int x = 0; x < N; ++x) {
                    int s = sp[idx(x, y, z)];
                    if (!s) continue;
                    ++population;
                    ++pop[s - 1];
                    auto& c = cnt[s - 1];
                    for (int dz = -1; dz <= 1; ++dz)
                        for (int dy = -1; dy <= 1; ++dy)
                            for (int dx = -1; dx <= 1; ++dx) {
                                if (!dx && !dy && !dz) continue;
                                int nx = x + dx, ny = y + dy, nz = z + dz;
                                if (wrap) {
                                    nx = (nx + N) % N; ny = (ny + N) % N; nz = (nz + N) % N;
                                } else if (nx < 0 || ny < 0 || nz < 0 || nx >= N || ny >= N || nz >= N) {
                                    continue;
                                }
                                int j = idx(nx, ny, nz);
                                ++c[j];
                                ++tot[j];
                            }
                }
    }

    void clear() {
        for (auto* v : {&sp, &age, &flash, &prev, &hunger}) std::fill(v->begin(), v->end(), 0);
        generation = 0; lastPop = -1; stillCount = 0; eaten = 0;
        recount();
    }

    // random mix of species in a cube centered at (cx,cy,cz)
    void blob(int cx, int cy, int cz, int side, float density, int onlySpecies) {
        std::uniform_real_distribution<float> d(0.f, 1.f);
        for (int z = cz - side / 2; z < cz - side / 2 + side; ++z)
            for (int y = cy - side / 2; y < cy - side / 2 + side; ++y)
                for (int x = cx - side / 2; x < cx - side / 2 + side; ++x) {
                    if (x < 0 || y < 0 || z < 0 || x >= N || y >= N || z >= N) continue;
                    if (d(rng) >= density) continue;
                    int i = idx(x, y, z);
                    if (sp[i]) continue;
                    sp[i] = (uint8_t)(onlySpecies ? onlySpecies : 1 + (int)(rng() % P.K));
                    age[i] = 2;
                }
    }

    void seed() {
        clear();
        blob(N / 2, N / 2, N / 2, P.seedSize * N / 40, P.density, 0);
        recount();
    }

    // Cube counts of species k (clipped at the walls) via three sliding-window passes.
    void boxCount(int k) {
        const int R = P.R;
        const size_t NN = (size_t)N * N;
        if (box[k].size() != (size_t)N * NN) { box[k].assign((size_t)N * NN, 0); bs1.assign((size_t)N * NN, 0); bs2.assign((size_t)N * NN, 0); bacc.assign(NN, 0); }
        const uint8_t want = (uint8_t)(k + 1);
        // pass 1: along x
        for (int z = 0; z < N; ++z)
            for (int y = 0; y < N; ++y) {
                const uint8_t* in = &sp[((size_t)z * N + y) * N];
                uint8_t* out = &bs1[((size_t)z * N + y) * N];
                int sum = 0;
                for (int x = 0; x < std::min(R, N); ++x) sum += in[x] == want;
                for (int x = 0; x < N; ++x) {
                    if (x + R < N) sum += in[x + R] == want;
                    if (x - R - 1 >= 0) sum -= in[x - R - 1] == want;
                    out[x] = (uint8_t)sum;
                }
            }
        // pass 2: along y (per z plane)
        std::vector<uint16_t> row(N);
        for (int z = 0; z < N; ++z) {
            std::fill(row.begin(), row.end(), 0);
            const uint8_t* plane = &bs1[(size_t)z * NN];
            uint8_t* outp = &bs2[(size_t)z * NN];
            for (int y = 0; y < std::min(R, N); ++y)
                for (int x = 0; x < N; ++x) row[x] += plane[(size_t)y * N + x];
            for (int y = 0; y < N; ++y) {
                if (y + R < N) for (int x = 0; x < N; ++x) row[x] += plane[(size_t)(y + R) * N + x];
                if (y - R - 1 >= 0) for (int x = 0; x < N; ++x) row[x] -= plane[(size_t)(y - R - 1) * N + x];
                for (int x = 0; x < N; ++x) outp[(size_t)y * N + x] = (uint8_t)row[x];
            }
        }
        // pass 3: along z
        std::fill(bacc.begin(), bacc.end(), 0);
        for (int z = 0; z < std::min(R, N); ++z)
            for (size_t i = 0; i < NN; ++i) bacc[i] += bs2[(size_t)z * NN + i];
        for (int z = 0; z < N; ++z) {
            if (z + R < N) for (size_t i = 0; i < NN; ++i) bacc[i] += bs2[(size_t)(z + R) * NN + i];
            if (z - R - 1 >= 0) for (size_t i = 0; i < NN; ++i) bacc[i] -= bs2[(size_t)(z - R - 1) * NN + i];
            std::copy(bacc.begin(), bacc.end(), box[k].begin() + (size_t)z * NN);
        }
    }

    void step() {
        const int K = P.K;
        eaten = 0;
        const size_t n = (size_t)N * N * N;
        const bool ltl = P.R > 0;
        const int asyncT = P.update >= 1.f ? 65536 : (int)(P.update * 65536.f);
        int bLo = 0, bHi = 0, dLo = 0, dHi = 0, eatLo = 0;
        if (ltl) {
            for (int k = 0; k < K; ++k) boxCount(k);
            const int V = (2 * P.R + 1) * (2 * P.R + 1) * (2 * P.R + 1) - 1;
            bLo = (int)std::ceil(P.b1 * V); bHi = (int)std::floor(P.b2 * V);
            dLo = (int)std::ceil(P.d1 * V); dHi = (int)std::floor(P.d2 * V);
            eatLo = std::max(1, (int)std::ceil(P.eatD * V));
        }
        for (size_t i = 0; i < n; ++i) {
            int s = sp[i], ns = 0;
            prev[i] = (uint8_t)s;
            flash[i] = 0;
            nhunger[i] = 0;
            if (asyncT < 65536 && (int)(rnd() & 0xFFFF) >= asyncT) {  // this cell sits out the step
                nsp[i] = (uint8_t)s;
                nage[i] = s ? (uint8_t)std::min(255, age[i] + 1) : 0;
                nhunger[i] = hunger[i];
                continue;
            }
            if (ltl) {
                if (s == 0) {
                    int best = -1, bestc = 0;
                    for (int k = 0; k < K; ++k) {
                        int c = box[k][i];
                        if (c >= bLo && c <= bHi && c > 0) {
                            if (c > bestc || (c == bestc && (rnd() & 1))) { best = k; bestc = c; }
                        }
                    }
                    ns = best + 1;
                } else {
                    int k = s - 1, own = box[k][i] - 1, pred = 0, predK = -1, predBest = 0;
                    for (int j = 1; j <= P.reach; ++j) {
                        int pk = (k + K - j) % K, c = box[pk][i];
                        pred += c;
                        if (c > predBest) { predBest = c; predK = pk; }
                    }
                    if (K > 1 && pred >= eatLo) { ns = predK + 1; flash[i] = 1; ++eaten; }
                    else if (own >= dLo && own <= dHi) ns = s;
                }
                nsp[i] = (uint8_t)ns;
                nage[i] = (ns == 0) ? 0 : (ns == s ? (uint8_t)std::min(255, age[i] + 1) : 1);
                continue;
            }
            if (s == 0) {
                if (tot[i] == 0) { nsp[i] = 0; nage[i] = 0; continue; }
                int best = -1, bestc = 0;
                for (int k = 0; k < K; ++k) {
                    int c = cnt[k][i];
                    if (c && ((P.birth >> c) & 1)) {
                        if ((P.needsPrey >> k) & 1) {  // hunters are only born where there is food
                            int fd = 0;
                            for (int j = 1; j <= P.reach; ++j) fd += cnt[(k + j) % K][i];
                            if (!fd) continue;
                        }
                        if (c > bestc || (c == bestc && (rnd() & 1))) { best = k; bestc = c; }
                    }
                }
                ns = best + 1;
            } else {
                int k = s - 1;
                int own = cnt[k][i];
                int pred = 0, prey = 0, predK = -1, predBest = 0;
                for (int j = 1; j <= P.reach; ++j) {
                    int pk = (k + K - j) % K, c = cnt[pk][i];
                    pred += c;
                    if (c > predBest) { predBest = c; predK = pk; }  // strongest hunter takes the cell
                    prey += cnt[(k + j) % K][i];
                }
                if (tot[i] > P.crowd) {
                    ns = 0;  // overcrowded: starves
                } else if (K > 1 && pred >= P.eatT) {
                    ns = predK + 1;
                    flash[i] = 1;
                    ++eaten;
                } else if (((P.survive >> own) & 1) || (K > 1 && prey > 0 && own >= P.fedMin)) {
                    ns = s;
                    if ((P.needsPrey >> k) & 1) {  // starvation clock
                        if (prey > 0) nhunger[i] = 0;
                        else if (hunger[i] >= P.grace) ns = 0;
                        else nhunger[i] = (uint8_t)(hunger[i] + 1);
                    }
                }
            }
            nsp[i] = (uint8_t)ns;
            nage[i] = (ns == 0) ? 0 : (ns == s ? (uint8_t)std::min(255, age[i] + 1) : 1);
        }
        sp.swap(nsp);
        age.swap(nage);
        hunger.swap(nhunger);
        ++generation;
        recount();

        // immigration: re-seed any extinct species as a small colony
        bool any = false;
        for (int k = 0; k < K; ++k)
            if (pop[k] == 0 && population > 0) {
                int m = 6;
                blob(m + (int)(rng() % (N - 2 * m)), m + (int)(rng() % (N - 2 * m)), m + (int)(rng() % (N - 2 * m)), 7, 0.6f, k + 1);
                any = true;
            }
        if (any) recount();

        stillCount = (population == lastPop) ? stillCount + 1 : 0;
        lastPop = population;
        if (population == 0 || (autoReseed && stillCount >= 40)) seed();
    }
};


const EcoPreset kEco[] = {
    {"Hunters (3 species)", 3, 1, bits(4, 7), bits(6, 6), 5, 5, 12, 0.3f, 8},
    {"Food chain (4 species)", 4, 1, bits(6, 10), bits(5, 5), 5, 2, 15, 0.3f, 8},
    {"Five-way war (each hunts the next two)", 5, 2, bits(4, 8), bits(5, 6), 12, 2, 18, 0.3f, 8},
};
constexpr int kNumEco = sizeof(kEco) / sizeof(kEco[0]);

// Preset slots (keys 1-9): 1 = swarm life, 2-4 ecosystems, 5-9 classic single-species rules.
enum SlotKind { SLOT_ECO, SLOT_CLASSIC, SLOT_SWARM };
struct Slot { SlotKind kind; int idx; };
const Slot kSlots[9] = {{SLOT_SWARM, 0}, {SLOT_ECO, 0}, {SLOT_ECO, 1}, {SLOT_ECO, 2}, {SLOT_CLASSIC, 0}, {SLOT_CLASSIC, 1}, {SLOT_CLASSIC, 2}, {SLOT_CLASSIC, 3}, {SLOT_CLASSIC, 4}};
const char* kSwarmName = "Swarm life (schools that hunt, merge and get eaten)";
constexpr int kNumSlots = 9;

// ---- rendering ----

struct Color { float r, g, b; };

GLuint g_sphereList = 0, g_sphereHi = 0, g_sphereLo = 0;

GLuint buildSphereList(int stacks, int slices) {
    const double pi = 3.14159265358979;
    GLuint list = glGenLists(1);
    glNewList(list, GL_COMPILE);
    for (int i = 0; i < stacks; ++i) {
        double a0 = pi * i / stacks - pi / 2, a1 = pi * (i + 1) / stacks - pi / 2;
        glBegin(GL_QUAD_STRIP);
        for (int j = 0; j <= slices; ++j) {
            double t = 2 * pi * j / slices;
            for (double a : {a1, a0}) {
                float x = (float)(std::cos(a) * std::cos(t)), y = (float)std::sin(a), z = (float)(std::cos(a) * std::sin(t));
                glNormal3f(x, y, z);
                glVertex3f(x, y, z);
            }
        }
        glEnd();
    }
    glEndList();
    return list;
}

void buildSphere() {
    g_sphereHi = buildSphereList(8, 12);
    g_sphereLo = buildSphereList(3, 5);  // used when there are very many cells
    g_sphereList = g_sphereHi;
}

void sphere(float cx, float cy, float cz, float rad, Color c, float a) {
    glColor4f(c.r, c.g, c.b, a);
    glPushMatrix();
    glTranslatef(cx, cy, cz);
    glScalef(rad, rad, rad);
    glCallList(g_sphereList);
    glPopMatrix();
}

void wireCube(float h) {
    glBegin(GL_LINE_LOOP); glVertex3f(-h, -h, -h); glVertex3f(h, -h, -h); glVertex3f(h, h, -h); glVertex3f(-h, h, -h); glEnd();
    glBegin(GL_LINE_LOOP); glVertex3f(-h, -h, h); glVertex3f(h, -h, h); glVertex3f(h, h, h); glVertex3f(-h, h, h); glEnd();
    glBegin(GL_LINES);
    glVertex3f(-h, -h, -h); glVertex3f(-h, -h, h);
    glVertex3f(h, -h, -h); glVertex3f(h, -h, h);
    glVertex3f(h, h, -h); glVertex3f(h, h, h);
    glVertex3f(-h, h, -h); glVertex3f(-h, h, h);
    glEnd();
}

// ---- app state ----

Life life;
Eco eco;
bool g_ecoMode = true;
int g_ecoPreset = 0;
int g_slot = 0;
HWND g_hwnd;
HDC g_dc;
HGLRC g_rc;
int g_w = 1100, g_h = 800;
float g_yaw = 35.f, g_pitch = 25.f, g_dist = 1.9f * N;
bool g_paused = false, g_ghosts = false, g_translucent = true, g_drag = false;
int g_lastX = 0, g_lastY = 0;
int g_stepMs = 150;
double g_acc = 0;  // ms since last generation

// ---- swarm preset: free-moving cells, simulated on their own thread so the view stays responsive ----
bool g_swarmMode = false;
Swarm swarm;
std::mutex g_swarmMx;  // guards `swarm`
std::thread g_swarmThread;
std::atomic<bool> g_quit{false};
std::atomic<long> g_swarmSteps{0};
std::atomic<int> g_swEaten{0}, g_swSplit{0}, g_swCount[8];  // eaten / splits over the last 100 steps; live counts

struct SwarmSnap {
    std::vector<float> data;  // 11 floats per cell: x y z species energy vx vy vz age mode sinceMeal
    int n = 0;
    float world = 100.f;
};
std::mutex g_snapMx;
SwarmSnap g_snap;

void swarmSnapshot() {  // caller holds g_swarmMx
    std::lock_guard<std::mutex> lk(g_snapMx);
    const size_t n = swarm.size();
    g_snap.n = (int)n;
    g_snap.world = swarm.P.world;
    g_snap.data.resize(n * 11);
    float* d = g_snap.data.data();
    for (size_t i = 0; i < n; ++i, d += 11) {
        d[0] = swarm.x[i]; d[1] = swarm.y[i]; d[2] = swarm.z[i]; d[3] = (float)swarm.sp[i]; d[4] = swarm.en[i];
        d[5] = swarm.vx[i]; d[6] = swarm.vy[i]; d[7] = swarm.vz[i]; d[8] = (float)swarm.born[i]; d[9] = (float)swarm.mode[i]; d[10] = (float)swarm.since[i];
    }
    for (int k = 0; k < 8; ++k) g_swCount[k] = swarm.count[k];
}

void swarmSeed(bool withSchools) {
    std::lock_guard<std::mutex> lk(g_swarmMx);
    swarm.clear();
    if (withSchools) swarm.seed(55, 60);
    g_swarmSteps = 0;
    g_swEaten = g_swSplit = 0;
    swarmSnapshot();
}

void swarmLoop() {
    using clk = std::chrono::steady_clock;
    int eatAcc = 0, splitAcc = 0, accSteps = 0;
    while (!g_quit) {
        auto t0 = clk::now();
        if (g_swarmMode && !g_paused) {
            std::lock_guard<std::mutex> lk(g_swarmMx);
            swarm.step();
            ++g_swarmSteps;
            eatAcc += swarm.eaten; splitAcc += swarm.splits;
            if (++accSteps >= 100) { g_swEaten = eatAcc; g_swSplit = splitAcc; eatAcc = splitAcc = accSteps = 0; }
            swarmSnapshot();
        }
        // the speed slider sets the interval between swarm steps (slider ms / 5)
        double interval = std::max(1.0, g_stepMs / 5.0);
        auto spent = std::chrono::duration<double, std::milli>(clk::now() - t0).count();
        if (spent < interval) std::this_thread::sleep_for(std::chrono::microseconds((int)((interval - spent) * 1000)));
    }
}

const Color kSpeciesColor[MAXK] = {
    {1.0f, 0.30f, 0.20f},   // 0 red
    {0.30f, 0.90f, 0.35f},  // 1 green
    {0.30f, 0.55f, 1.0f},   // 2 blue
    {1.0f, 0.85f, 0.20f},   // 3 yellow
    {0.90f, 0.35f, 0.90f},  // 4 magenta
};
const char* kSpeciesName[MAXK] = {"red", "green", "blue", "yellow", "magenta"};

std::vector<float> g_ptPos, g_ptCol;

// Swarm preset: each cell is drawn at its position, colored by its own state (see look() below).
void renderSwarm(float alpha) {
    static std::vector<float> data;
    int n;
    float world;
    {
        std::lock_guard<std::mutex> lk(g_snapMx);
        data = g_snap.data;
        n = g_snap.n;
        world = g_snap.world;
    }
    if (n == 0) return;
    const float scale = (float)N / world;  // world units -> aquarium voxels
    const float off = N / 2.f;
    const float pixPerUnit = g_h / (0.828f * g_dist);
    const float cellPx = 0.6f * scale * pixPerUnit;
    const bool points = n > 14000 || cellPx < 4.f;
    // Color is the CELL's own state (not its species or school), the same rule for every cell:
    //   white = just ate, green = newborn, red = starving, cyan = fleeing, orange = hunting, purple = exploring, blue = calm
    auto look = [&](const float* d, Color& c) {
        const float energy = d[4], age = d[8], sinceMeal = d[10];
        const int mode = (int)d[9];
        if (sinceMeal < 8.f) { float f = 1.f - sinceMeal / 8.f; c = Color{0.85f + 0.15f * f, 0.85f + 0.15f * f, 0.85f + 0.15f * f}; }
        else if (age < 12.f) c = Color{0.25f, 1.0f, 0.35f};
        else if (energy < 0.35f) c = Color{1.0f, 0.15f, 0.15f};
        else if (mode & 2) c = Color{0.2f, 0.9f, 1.0f};
        else if (mode & 1) c = Color{1.0f, 0.6f, 0.1f};
        else if (mode & 4) c = Color{0.75f, 0.4f, 1.0f};
        else c = Color{0.25f, 0.45f, 1.0f};
    };
    if (points) {
        glDisable(GL_LIGHTING);
        g_ptPos.clear(); g_ptCol.clear();
        for (int i = 0; i < n; ++i) {
            const float* d = &data[(size_t)i * 11];
            Color c; look(d, c);
            g_ptPos.push_back(d[0] * scale - off); g_ptPos.push_back(d[1] * scale - off); g_ptPos.push_back(d[2] * scale - off);
            g_ptCol.push_back(c.r); g_ptCol.push_back(c.g); g_ptCol.push_back(c.b); g_ptCol.push_back(alpha);
        }
        glEnable(GL_POINT_SMOOTH);
        glPointSize(std::max(2.f, std::min(40.f, cellPx * 1.2f)));
        glEnableClientState(GL_VERTEX_ARRAY);
        glEnableClientState(GL_COLOR_ARRAY);
        glVertexPointer(3, GL_FLOAT, 0, g_ptPos.data());
        glColorPointer(4, GL_FLOAT, 0, g_ptCol.data());
        glDrawArrays(GL_POINTS, 0, (GLsizei)(g_ptPos.size() / 3));
        glDisableClientState(GL_COLOR_ARRAY);
        glDisableClientState(GL_VERTEX_ARRAY);
        glDisable(GL_POINT_SMOOTH);
        glEnable(GL_LIGHTING);
    } else {
        g_sphereList = cellPx < 12.f ? g_sphereLo : g_sphereHi;
        for (int i = 0; i < n; ++i) {
            const float* d = &data[(size_t)i * 11];
            Color c; look(d, c);
            sphere(d[0] * scale - off, d[1] * scale - off, d[2] * scale - off, 0.55f * scale, c, alpha);
        }
    }
}

// Species k hunts species k+1. Cells that were just eaten flash white-hot in the predator's color;
// newborns grow in; dead cells shrink away.
// Few cells / close zoom: lit spheres. Huge populations / far zoom: GL points (much faster).

void ecoCellLook(size_t i, float ease, float alpha, Color& c, float& scale, float& a) {
    int s = eco.sp[i], p = eco.prev[i];
    scale = 1.f; a = alpha;
    if (s) {
        c = kSpeciesColor[s - 1];
        int ag = eco.age[i];
        float shade = 0.7f + 0.3f * std::min(ag, 8) / 8.f;  // mature bodies glow brighter
        if (eco.P.differentiate) {
            // Cell types emerge from context alone (every cell runs the same rule): cells on a body's
            // surface (few kin neighbors) form a pale "membrane"; fully enclosed cells form a deep "core".
            float core = std::max(0.f, std::min(1.f, (eco.cnt[s - 1][i] - 9) / 12.f));
            float mem = 1.f - core;
            shade = 0.55f + 0.5f * mem;
            c = Color{c.r + (1.f - c.r) * 0.35f * mem, c.g + (1.f - c.g) * 0.35f * mem, c.b + (1.f - c.b) * 0.35f * mem};
        }
        c = Color{c.r * shade, c.g * shade, c.b * shade};
        if (eco.flash[i]) {  // eaten this step: bright bite flash, fading back to normal
            float f = 1.f - ease;
            c = Color{c.r + (1.f - c.r) * 0.8f * f, c.g + (1.f - c.g) * 0.8f * f, c.b + (1.f - c.b) * 0.8f * f};
            scale = 1.f + 0.5f * f;
        } else if (ag == 1) {
            scale = 0.15f + 0.85f * ease;
        }
    } else {
        c = kSpeciesColor[p - 1];
        scale = 1.f - ease;
        a = alpha * 0.6f;
    }
}

void renderEcoCells(float ease, float alpha) {
    const size_t total = (size_t)N * N * N;
    const float off = N / 2.f - 0.5f;
    const float pixPerUnit = g_h / (0.828f * g_dist);  // projected pixels per world unit at the box center
    const float cellPx = 0.6f * pixPerUnit;
    const bool points = eco.population > 50000 || cellPx < 4.f;

    if (points) {
        glDisable(GL_LIGHTING);
        g_ptPos.clear(); g_ptCol.clear();
        for (size_t i = 0; i < total; ++i) {
            if (!eco.sp[i] && !eco.prev[i]) continue;
            Color c; float scale, a;
            ecoCellLook(i, ease, alpha, c, scale, a);
            if (scale < 0.04f) continue;
            int x = (int)(i % N), y = (int)((i / N) % N), z = (int)(i / ((size_t)N * N));
            g_ptPos.push_back(x - off); g_ptPos.push_back(y - off); g_ptPos.push_back(z - off);
            float fade = std::min(1.f, 0.35f + scale * 0.65f);
            g_ptCol.push_back(c.r); g_ptCol.push_back(c.g); g_ptCol.push_back(c.b); g_ptCol.push_back(a * fade);
        }
        glEnable(GL_POINT_SMOOTH);
        glPointSize(std::max(1.5f, std::min(40.f, cellPx * 1.1f)));
        glEnableClientState(GL_VERTEX_ARRAY);
        glEnableClientState(GL_COLOR_ARRAY);
        glVertexPointer(3, GL_FLOAT, 0, g_ptPos.data());
        glColorPointer(4, GL_FLOAT, 0, g_ptCol.data());
        glDrawArrays(GL_POINTS, 0, (GLsizei)(g_ptPos.size() / 3));
        glDisableClientState(GL_COLOR_ARRAY);
        glDisableClientState(GL_VERTEX_ARRAY);
        glDisable(GL_POINT_SMOOTH);
        glEnable(GL_LIGHTING);
        return;
    }

    g_sphereList = cellPx < 9.f ? g_sphereLo : g_sphereHi;
    for (size_t i = 0; i < total; ++i) {
        if (!eco.sp[i] && !eco.prev[i]) continue;
        Color c; float scale, a;
        ecoCellLook(i, ease, alpha, c, scale, a);
        if (scale < 0.04f) continue;
        int x = (int)(i % N), y = (int)((i / N) % N), z = (int)(i / ((size_t)N * N));
        sphere(x - off, y - off, z - off, 0.3f * scale, c, a);
    }
}

GLuint g_fontBase = 0;

void buildFont() {
    HFONT f = CreateFontA(-16, 0, 0, 0, FW_NORMAL, FALSE, FALSE, FALSE, ANSI_CHARSET, OUT_DEFAULT_PRECIS,
                          CLIP_DEFAULT_PRECIS, ANTIALIASED_QUALITY, FIXED_PITCH | FF_MODERN, "Consolas");
    HGDIOBJ old = SelectObject(g_dc, f);
    g_fontBase = glGenLists(96);
    wglUseFontBitmapsA(g_dc, 32, 96, g_fontBase);
    SelectObject(g_dc, old);
    DeleteObject(f);
}

void drawText(int x, int y, const char* text) {
    glRasterPos2i(x, y);
    glListBase(g_fontBase - 32);
    glCallLists((GLsizei)std::strlen(text), GL_UNSIGNED_BYTE, text);
}

// ---- speed slider (top right). Log scale: right = faster (10 ms/step), left = slower (2000 ms/step) ----
constexpr int kSliderW = 200, kSliderMargin = 20, kSliderTrackY = 40;
bool g_sliderDrag = false;
bool g_help = false, g_pausedBeforeHelp = false;
void toggleHelp() {
    g_help = !g_help;
    if (g_help) { g_pausedBeforeHelp = g_paused; g_paused = true; }
    else g_paused = g_pausedBeforeHelp;
}
int sliderX0() { return g_w - kSliderW - kSliderMargin; }
float sliderPos() { return (float)(std::log(2000.0 / g_stepMs) / std::log(200.0)); }
bool overSlider(int x, int y) {
    return x >= sliderX0() - 10 && x <= sliderX0() + kSliderW + 10 && y >= 26 && y <= 56;
}
void setSliderFromX(int x) {
    float p = std::max(0.f, std::min(1.f, (x - sliderX0()) / (float)kSliderW));
    g_stepMs = (int)std::lround(2000.0 * std::pow(0.005, p));
    g_stepMs = std::max(10, std::min(2000, g_stepMs));
}

// Preset number + name, top-left corner; speed slider, top right.
void drawOverlay() {
    char buf[160];
    int n = g_slot + 1;
    const char* name = g_swarmMode ? kSwarmName : g_ecoMode ? eco.P.name : kRules[life.rule].name;
    std::snprintf(buf, sizeof buf, "Preset %d: %s", n, name);

    glDisable(GL_DEPTH_TEST);
    glDisable(GL_LIGHTING);
    glDisable(GL_CULL_FACE);
    glEnable(GL_BLEND);
    glBlendFunc(GL_SRC_ALPHA, GL_ONE_MINUS_SRC_ALPHA);
    glMatrixMode(GL_PROJECTION);
    glLoadIdentity();
    glOrtho(0, g_w, g_h, 0, -1, 1);
    glMatrixMode(GL_MODELVIEW);
    glLoadIdentity();
    glColor4f(1.f, 1.f, 1.f, 1.f);
    drawText(12, 22, buf);

    // speed slider
    char sb[64];
    std::snprintf(sb, sizeof sb, "Speed: %d ms/step%s", g_stepMs, g_paused ? " (paused)" : "");
    drawText(sliderX0(), 22, sb);
    const float x0 = (float)sliderX0(), x1 = x0 + kSliderW, ty = (float)kSliderTrackY;
    const float kx = x0 + sliderPos() * kSliderW;
    glLineWidth(2.f);
    glColor4f(0.5f, 0.5f, 0.55f, 1.f);
    glBegin(GL_LINES); glVertex2f(x0, ty); glVertex2f(x1, ty); glEnd();
    glColor4f(0.3f, 0.7f, 1.f, 1.f);
    glBegin(GL_LINES); glVertex2f(x0, ty); glVertex2f(kx, ty); glEnd();
    glColor4f(1.f, 1.f, 1.f, 1.f);
    glBegin(GL_QUADS);
    glVertex2f(kx - 1.5f, ty - 9); glVertex2f(kx + 1.5f, ty - 9); glVertex2f(kx + 1.5f, ty + 9); glVertex2f(kx - 1.5f, ty + 9);
    glEnd();
    glLineWidth(1.f);
    drawText(12, 42, "H: help");

    if (g_help) {
        static const char* lines[] = {
            "Keyboard shortcuts",
            "",
            "Space      Pause / resume",
            "N          Step one generation",
            "R          Reseed current preset",
            "C          Clear the grid",
            "1          Swarm life: schools that hunt, merge, get eaten",
            "2-4        Ecosystems: hunters, food chain, five-way war",
            "5-9        Classic rules: pyroclastic, builder, slow decay,",
            "           crystal growth, Bays 4555",
            "P          Add a school of cells (preset 1)",
            "Up / Down  Faster / slower (or drag the slider)",
            "W          Toggle wrap-around edges",
            "A          Toggle auto-reseed",
            "G          Toggle birth ghosts (classic rules)",
            "T          Toggle translucent / opaque cells",
            "F11        Toggle fullscreen",
            "Esc        Leave fullscreen, or quit",
            "Q          Quit",
            "H          Close this help",
            "",
            "Mouse: drag = rotate, wheel = zoom, slider = speed",
            "Right-drag: draw cells (on the plane through the center)",
        };
        const int n = (int)(sizeof(lines) / sizeof(lines[0]));
        const int lineH = 22, charW = 9, pad = 24;
        size_t maxc = 0;
        for (int i = 0; i < n; ++i) maxc = std::max(maxc, std::strlen(lines[i]));
        const float pw = (float)(maxc * charW + 2 * pad), ph = (float)(n * lineH + 2 * pad);
        const float px = (g_w - pw) / 2.f, py = (g_h - ph) / 2.f;

        glColor4f(0.f, 0.f, 0.f, 0.55f);  // dim the scene
        glBegin(GL_QUADS);
        glVertex2f(0, 0); glVertex2f((float)g_w, 0); glVertex2f((float)g_w, (float)g_h); glVertex2f(0, (float)g_h);
        glEnd();
        glColor4f(0.08f, 0.08f, 0.08f, 0.96f);  // panel
        glBegin(GL_QUADS);
        glVertex2f(px, py); glVertex2f(px + pw, py); glVertex2f(px + pw, py + ph); glVertex2f(px, py + ph);
        glEnd();
        glColor4f(0.55f, 0.55f, 0.55f, 1.f);  // border
        glBegin(GL_LINE_LOOP);
        glVertex2f(px, py); glVertex2f(px + pw, py); glVertex2f(px + pw, py + ph); glVertex2f(px, py + ph);
        glEnd();
        for (int i = 0; i < n; ++i) {
            if (i == 0) glColor4f(0.45f, 0.8f, 1.f, 1.f); else glColor4f(1.f, 1.f, 1.f, 1.f);
            drawText((int)px + pad, (int)py + pad + (i + 1) * lineH - 6, lines[i]);
        }
    }
}

bool g_fullscreen = false;
WINDOWPLACEMENT g_prevPlacement{};

void toggleFullscreen() {
    DWORD style = (DWORD)GetWindowLongA(g_hwnd, GWL_STYLE);
    if (!g_fullscreen) {
        MONITORINFO mi{};
        mi.cbSize = sizeof(mi);
        g_prevPlacement.length = sizeof(g_prevPlacement);
        if (GetWindowPlacement(g_hwnd, &g_prevPlacement) &&
            GetMonitorInfoA(MonitorFromWindow(g_hwnd, MONITOR_DEFAULTTOPRIMARY), &mi)) {
            SetWindowLongA(g_hwnd, GWL_STYLE, (LONG)(style & ~WS_OVERLAPPEDWINDOW));
            SetWindowPos(g_hwnd, HWND_TOP, mi.rcMonitor.left, mi.rcMonitor.top, mi.rcMonitor.right - mi.rcMonitor.left,
                         mi.rcMonitor.bottom - mi.rcMonitor.top, SWP_NOOWNERZORDER | SWP_FRAMECHANGED);
            g_fullscreen = true;
        }
    } else {
        SetWindowLongA(g_hwnd, GWL_STYLE, (LONG)(style | WS_OVERLAPPEDWINDOW));
        SetWindowPlacement(g_hwnd, &g_prevPlacement);
        SetWindowPos(g_hwnd, nullptr, 0, 0, 0, 0,
                     SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOOWNERZORDER | SWP_FRAMECHANGED);
        g_fullscreen = false;
    }
}

// ---- scripted screenshots: gol3d.exe <preset> --shots <prefix> <seconds>:<dist>:<yaw>:<pitch> ... ----
// At each given time since launch the camera is set as specified, a frame is rendered, and the OpenGL back buffer is
// written to <prefix>_<n>.bmp. The program quits after the last shot.
struct Shot { double t; float dist, yaw, pitch; };
std::vector<Shot> g_shots;
std::string g_shotPrefix;
size_t g_shotIdx = 0;
bool g_shotArmed = false;
int g_shotWait = 0;

void saveScreenshot() {
    const int w = g_w, h = g_h, stride = (w * 3 + 3) & ~3;
    std::vector<unsigned char> px((size_t)w * h * 3), out((size_t)stride * h, 0);
    glPixelStorei(GL_PACK_ALIGNMENT, 1);
    glReadBuffer(GL_BACK);
    glReadPixels(0, 0, w, h, GL_RGB, GL_UNSIGNED_BYTE, px.data());
    for (int y = 0; y < h; ++y)
        for (int x = 0; x < w; ++x) {
            const unsigned char* s = &px[((size_t)y * w + x) * 3];
            unsigned char* d = &out[(size_t)y * stride + x * 3];
            d[0] = s[2]; d[1] = s[1]; d[2] = s[0];  // RGB -> BGR (rows are already bottom-up, as BMP wants)
        }
    char name[512];
    std::snprintf(name, sizeof name, "%s_%zu.bmp", g_shotPrefix.c_str(), g_shotIdx + 1);
    FILE* f = std::fopen(name, "wb");
    if (!f) return;
    unsigned char hdr[54] = {'B', 'M'};
    auto put32 = [&](int off, uint32_t v) { for (int i = 0; i < 4; ++i) hdr[off + i] = (unsigned char)(v >> (8 * i)); };
    put32(2, 54 + (uint32_t)out.size()); put32(10, 54); put32(14, 40); put32(18, (uint32_t)w); put32(22, (uint32_t)h);
    hdr[26] = 1; hdr[28] = 24; put32(34, (uint32_t)out.size());
    std::fwrite(hdr, 1, 54, f);
    std::fwrite(out.data(), 1, out.size(), f);
    std::fclose(f);
}

void render() {
    glViewport(0, 0, g_w, g_h);
    glClearColor(0.f, 0.f, 0.f, 1.f);
    glClear(GL_COLOR_BUFFER_BIT | GL_DEPTH_BUFFER_BIT);
    glEnable(GL_DEPTH_TEST);
    glEnable(GL_CULL_FACE);
    glCullFace(GL_BACK);

    glMatrixMode(GL_PROJECTION);
    glLoadIdentity();
    double nearP = 0.5, top = nearP * std::tan(45.0 * 3.14159265 / 360.0);
    double aspect = g_h ? (double)g_w / g_h : 1.0;
    glFrustum(-top * aspect, top * aspect, -top, top, nearP, 5000.0);

    glMatrixMode(GL_MODELVIEW);
    glLoadIdentity();
    {
        const float pos[4] = {0.3f, 0.6f, 1.f, 0.f};
        glLightfv(GL_LIGHT0, GL_POSITION, pos);
    }
    glTranslatef(0, 0, -g_dist);
    glRotatef(g_pitch, 1, 0, 0);
    glRotatef(g_yaw, 0, 1, 0);

    const Rule& r = kRules[life.rule];
    const float off = N / 2.f - 0.5f;

    // bounding box
    glDisable(GL_LIGHTING);
    glDisable(GL_CULL_FACE);
    glColor4f(0.45f, 0.45f, 0.5f, 1.f);
    wireCube(N / 2.f);
    glEnable(GL_CULL_FACE);

    const Color born{0.25f, 1.0f, 0.35f}, stable{0.25f, 0.55f, 1.0f}, crowded{1.0f, 0.2f, 0.15f},
        lonely{0.75f, 0.3f, 0.95f}, decayA{1.0f, 0.65f, 0.1f}, decayB{0.62f, 0.62f, 0.68f};
    const float alpha = g_translucent ? 0.5f : 1.f;
    const float t = g_paused ? 1.f : std::min(1.f, (float)(g_acc / g_stepMs));  // progress toward next generation
    const float ease = t * t * (3.f - 2.f * t);
    const int S = r.states;
    int firstSurvive = 0;
    while (firstSurvive < 27 && !((r.survive >> firstSurvive) & 1)) ++firstSurvive;

    glEnable(GL_LIGHTING);
    glEnable(GL_LIGHT0);
    glEnable(GL_COLOR_MATERIAL);
    glEnable(GL_NORMALIZE);
    { const float amb[4] = {0.35f, 0.35f, 0.35f, 1.f}; glLightModelfv(GL_LIGHT_MODEL_AMBIENT, amb); }
    glEnable(GL_BLEND);
    glBlendFunc(GL_SRC_ALPHA, GL_ONE_MINUS_SRC_ALPHA);
    if (g_translucent) glDepthMask(GL_FALSE);

    if (g_swarmMode) {
        renderSwarm(alpha);
    } else if (g_ecoMode) {
        renderEcoCells(ease, alpha);
    } else {
    // Cells breathe: newborns grow in, dying cells shrink and fade out between generations.
    for (int z = 0; z < N; ++z)
        for (int y = 0; y < N; ++y)
            for (int x = 0; x < N; ++x) {
                int i = Life::idx(x, y, z);
                int s = life.state[i];
                float scale = 1.f, a = alpha;
                Color c;
                if (s == 1) {
                    int n = life.nbr[i];
                    if (life.age[i] == 1) { c = born; scale = 0.15f + 0.85f * ease; }
                    else if ((r.survive >> n) & 1) c = stable;
                    else c = (n < firstSurvive) ? lonely : crowded;  // dies next step
                } else if (s >= 2) {
                    float f = ((s - 2) + t) / (float)(S - 2);  // 0 (just started dying) .. 1 (gone)
                    scale = 1.f - f;
                    c = Color{decayA.r + (decayB.r - decayA.r) * f, decayA.g + (decayB.g - decayA.g) * f,
                              decayA.b + (decayB.b - decayA.b) * f};
                    a = alpha * (0.35f + 0.65f * scale);
                } else if (S == 2 && life.prevAlive[i]) {
                    scale = 1.f - ease;  // just died: shrink away
                    c = decayA;
                } else {
                    continue;
                }
                if (scale < 0.04f) continue;
                sphere(x - off, y - off, z - off, 0.3f * scale, c, a);
            }

    if (g_ghosts) {
        glDepthMask(GL_FALSE);
        for (int z = 0; z < N; ++z)
            for (int y = 0; y < N; ++y)
                for (int x = 0; x < N; ++x) {
                    int i = Life::idx(x, y, z);
                    if (life.state[i] != 0 || !((r.birth >> life.nbr[i]) & 1)) continue;
                    sphere(x - off, y - off, z - off, 0.15f, Color{0.95f, 0.75f, 0.0f}, 0.45f);
                }
    }
    g_sphereList = g_sphereHi;
    }
    glDepthMask(GL_TRUE);
    glDisable(GL_LIGHTING);
    glDisable(GL_BLEND);
    drawOverlay();
    glDisable(GL_BLEND);
    if (g_shotArmed && --g_shotWait <= 0) {
        saveScreenshot();
        g_shotArmed = false;
        if (++g_shotIdx >= g_shots.size()) PostQuitMessage(0);
    }
    SwapBuffers(g_dc);
}

// Eco presets are filled in by the table below.
void simSeed() { if (g_swarmMode) swarmSeed(true); else if (g_ecoMode) eco.seed(); else life.seed(); }
void simClear() { if (g_swarmMode) swarmSeed(false); else if (g_ecoMode) eco.clear(); else life.clear(); }
// The swarm preset steps itself on its own thread; only manual single-steps (N key) come through here.
void simStep() {
    if (g_swarmMode) {
        std::lock_guard<std::mutex> lk(g_swarmMx);
        swarm.step();
        ++g_swarmSteps;
        swarmSnapshot();
    } else if (g_ecoMode) eco.step();
    else life.step();
}

void selectPreset(int n) {  // n: 0-based slot (key - '1')
    g_slot = n;
    const Slot& sl = kSlots[n];
    g_swarmMode = sl.kind == SLOT_SWARM;
    if (sl.kind == SLOT_ECO) { g_ecoMode = true; g_ecoPreset = sl.idx; eco.P = kEco[sl.idx]; }
    else if (sl.kind == SLOT_CLASSIC) { g_ecoMode = false; life.rule = sl.idx; }
    else { g_ecoMode = false; }
    simSeed();
}

// ---- shift+drag painting ----
bool g_painting = false;
int g_paintSpecies = 0;
std::mt19937 g_paintRng{std::random_device{}()};

// Cast the mouse ray into the scene and return where it meets the plane through the aquarium's center that faces
// the camera, in aquarium coordinates (centered, -N/2..N/2). Returns false if that point is outside the box.
bool mouseToWorld(int mx, int my, float& wx, float& wy, float& wz) {
    if (g_w <= 0 || g_h <= 0) return false;
    const double nearP = 0.5, top = nearP * std::tan(45.0 * 3.14159265 / 360.0), aspect = (double)g_w / g_h;
    const double xn = 2.0 * mx / g_w - 1.0, yn = 1.0 - 2.0 * my / g_h;
    const double s = g_dist / nearP;
    double X = xn * top * aspect * s, Y = yn * top * s, Z = 0;  // eye-space point on the plane, relative to the box center
    const double rad = 3.14159265358979 / 180.0;
    // undo glRotatef(pitch, x) then glRotatef(yaw, y)
    double th = -g_pitch * rad, ph = -g_yaw * rad;
    double y1 = Y * std::cos(th) - Z * std::sin(th), z1 = Y * std::sin(th) + Z * std::cos(th), x1 = X;
    double x2 = x1 * std::cos(ph) + z1 * std::sin(ph), z2 = -x1 * std::sin(ph) + z1 * std::cos(ph), y2 = y1;
    wx = (float)x2; wy = (float)y2; wz = (float)z2;
    const float h = N / 2.f;
    return std::fabs(wx) < h && std::fabs(wy) < h && std::fabs(wz) < h;
}

void paintAt(float wx, float wy, float wz) {
    const float cx = wx + N / 2.f, cy = wy + N / 2.f, cz = wz + N / 2.f;  // voxel coordinates
    std::uniform_real_distribution<float> u(0.f, 1.f);
    if (g_swarmMode) {
        std::lock_guard<std::mutex> lk(g_swarmMx);
        const float k = swarm.P.world / N;  // aquarium voxels -> swarm world units
        for (int i = 0; i < 6; ++i)
            swarm.addCell(swarm.clampW((cx + (u(g_paintRng) - 0.5f) * 3.f) * k), swarm.clampW((cy + (u(g_paintRng) - 0.5f) * 3.f) * k),
                          swarm.clampW((cz + (u(g_paintRng) - 0.5f) * 3.f) * k), g_paintSpecies % swarm.P.K, swarm.P.startE);
        swarm.recount();
        swarmSnapshot();
        return;
    }
    const int R = 2;
    bool any = false;
    for (int dz = -R; dz <= R; ++dz)
        for (int dy = -R; dy <= R; ++dy)
            for (int dx = -R; dx <= R; ++dx) {
                if (dx * dx + dy * dy + dz * dz > R * R + 1) continue;
                int x = (int)cx + dx, y = (int)cy + dy, z = (int)cz + dz;
                if (x < 0 || y < 0 || z < 0 || x >= N || y >= N || z >= N) continue;
                if (u(g_paintRng) > 0.75f) continue;
                size_t i = Life::idx(x, y, z);
                if (g_ecoMode) { eco.sp[i] = (uint8_t)(1 + g_paintSpecies % eco.P.K); eco.age[i] = 2; }
                else { life.state[i] = 1; life.age[i] = 2; }
                any = true;
            }
    if (any) { if (g_ecoMode) eco.recount(); else life.countNeighbors(); }
}

void paintFromMouse(int mx, int my) {
    float wx, wy, wz;
    if (mouseToWorld(mx, my, wx, wy, wz)) paintAt(wx, wy, wz);
}

void updateTitle() {
    char buf[768];
    if (g_swarmMode) {
        std::snprintf(buf, sizeof buf,
                      "3D Swarm | %d: %s | step %ld | species A=%d B=%d C=%d (A eats B eats C eats A) | last 100 steps: %d eaten, %d split | cell colors: white=just ate green=newborn red=starving cyan=fleeing orange=hunting purple=exploring blue=calm | P adds a school%s | %s",
                      g_slot + 1, kSwarmName, (long)g_swarmSteps, (int)g_swCount[0], (int)g_swCount[1], (int)g_swCount[2], (int)g_swEaten,
                      (int)g_swSplit, g_paused ? " | PAUSED" : "", kHelp);
    } else if (g_ecoMode) {
        char sp[160] = "";
        for (int k = 0; k < eco.P.K; ++k) {
            char t[40];
            std::snprintf(t, sizeof t, "%s%s=%d", k ? " " : "", kSpeciesName[k], eco.pop[k]);
            std::strcat(sp, t);
        }
        std::snprintf(buf, sizeof buf,
                      "3D Ecosystem | %d: %s | gen %d | %s | eaten/step %d | %d ms/step%s%s | each color eats the next (%s>%s>...>%s) | %s",
                      g_slot + 1, eco.P.name, eco.generation, sp, eco.eaten, g_stepMs,
                      g_paused ? " | PAUSED" : "", eco.wrap ? " | wrap" : "", kSpeciesName[0], kSpeciesName[1],
                      kSpeciesName[eco.P.K - 1], kHelp);
    } else {
        std::snprintf(buf, sizeof buf,
                      "3D Life | %d: %s | gen %d | pop %d | %d ms/step%s%s | green=born blue=survives red=crowded purple=lonely orange>gray=decaying yellow=will be born (G) | %s",
                      g_slot + 1, kRules[life.rule].name, life.generation, life.population, g_stepMs,
                      g_paused ? " | PAUSED" : "", life.wrap ? " | wrap" : "", kHelp);
    }
    SetWindowTextA(g_hwnd, buf);
}

LRESULT CALLBACK wndProc(HWND h, UINT m, WPARAM w, LPARAM l) {
    switch (m) {
    case WM_SIZE:
        g_w = LOWORD(l); g_h = HIWORD(l);
        return 0;
    case WM_LBUTTONDOWN:
        if (g_help) return 0;
        if (overSlider((short)LOWORD(l), (short)HIWORD(l))) {
            g_sliderDrag = true;
            setSliderFromX((short)LOWORD(l));
            SetCapture(h);
            updateTitle();
            return 0;
        }
        g_drag = true; g_lastX = (short)LOWORD(l); g_lastY = (short)HIWORD(l);
        SetCapture(h);
        return 0;
    case WM_LBUTTONUP:
        g_drag = false; g_sliderDrag = false; ReleaseCapture();
        return 0;
    case WM_RBUTTONDOWN:  // right-drag: draw cells
        if (g_help) return 0;
        g_painting = true;
        g_paintSpecies = (int)(g_paintRng() % 5);
        SetCapture(h);
        paintFromMouse((short)LOWORD(l), (short)HIWORD(l));
        return 0;
    case WM_RBUTTONUP:
        g_painting = false;
        ReleaseCapture();
        return 0;
    case WM_MOUSEMOVE:
        if (g_painting) {
            paintFromMouse((short)LOWORD(l), (short)HIWORD(l));
        } else if (g_sliderDrag) {
            setSliderFromX((short)LOWORD(l));
        } else if (g_drag) {
            int x = (short)LOWORD(l), y = (short)HIWORD(l);
            g_yaw += (x - g_lastX) * 0.4f;
            g_pitch = std::max(-89.f, std::min(89.f, g_pitch + (y - g_lastY) * 0.4f));
            g_lastX = x; g_lastY = y;
        }
        return 0;
    case WM_MOUSEWHEEL:
        if (g_help) return 0;
        g_dist *= (GET_WHEEL_DELTA_WPARAM(w) > 0) ? 0.92f : 1.087f;
        g_dist = std::max(10.f, std::min(4.f * N, g_dist));
        return 0;
    case WM_KEYDOWN:
        if (g_help) {  // modal: only help/quit/fullscreen keys work
            if (w == 'H' || w == VK_ESCAPE) toggleHelp();
            else if (w == 'Q') PostQuitMessage(0);
            else if (w == VK_F11) toggleFullscreen();
            updateTitle();
            return 0;
        }
        switch (w) {
        case 'H': toggleHelp(); break;
        case 'Q': PostQuitMessage(0); break;
        case VK_ESCAPE: if (g_fullscreen) toggleFullscreen(); else PostQuitMessage(0); break;
        case VK_F11: toggleFullscreen(); break;
        case VK_SPACE: g_paused = !g_paused; break;
        case 'N': simStep(); break;
        case 'R': simSeed(); break;
        case 'C': simClear(); break;
        case 'W': life.wrap = eco.wrap = !life.wrap; life.countNeighbors(); eco.recount(); break;
        case 'P': if (g_swarmMode) {
            std::lock_guard<std::mutex> lk(g_swarmMx);
            float W = swarm.P.world;
            swarm.addSchool(15 + swarm.urand() * (W - 30), 15 + swarm.urand() * (W - 30), 15 + swarm.urand() * (W - 30), (int)(swarm.rng() % swarm.P.K), 60, 3.5f);
            swarm.recount();
            swarmSnapshot();
        } break;
        case 'A': life.autoReseed = eco.autoReseed = !life.autoReseed; break;
        case 'G': g_ghosts = !g_ghosts; break;
        case 'T': g_translucent = !g_translucent; break;
        case VK_UP: g_stepMs = std::max(10, g_stepMs - (g_stepMs > 100 ? 50 : 10)); break;
        case VK_DOWN: g_stepMs = std::min(2000, g_stepMs + (g_stepMs >= 100 ? 50 : 10)); break;
        default:
            if (w >= '1' && w < '1' + kNumSlots) selectPreset((int)(w - '1'));
        }
        updateTitle();
        return 0;
    case WM_DESTROY:
        PostQuitMessage(0);
        return 0;
    }
    return DefWindowProcA(h, m, w, l);
}

}  // namespace

int WINAPI WinMain(HINSTANCE inst, HINSTANCE, LPSTR cmdLine, int) {
    WNDCLASSA wc{};
    wc.style = CS_OWNDC;
    wc.lpfnWndProc = wndProc;
    wc.hInstance = inst;
    wc.hCursor = LoadCursor(nullptr, IDC_ARROW);
    wc.lpszClassName = "Life3D";
    RegisterClassA(&wc);

    RECT rc{0, 0, g_w, g_h};
    AdjustWindowRect(&rc, WS_OVERLAPPEDWINDOW, FALSE);
    g_hwnd = CreateWindowA("Life3D", "3D Life", WS_OVERLAPPEDWINDOW | WS_VISIBLE, CW_USEDEFAULT, CW_USEDEFAULT,
                           rc.right - rc.left, rc.bottom - rc.top, nullptr, nullptr, inst, nullptr);
    if (!g_hwnd) return 1;

    g_dc = GetDC(g_hwnd);
    PIXELFORMATDESCRIPTOR pfd{};
    pfd.nSize = sizeof pfd;
    pfd.nVersion = 1;
    pfd.dwFlags = PFD_DRAW_TO_WINDOW | PFD_SUPPORT_OPENGL | PFD_DOUBLEBUFFER;
    pfd.iPixelType = PFD_TYPE_RGBA;
    pfd.cColorBits = 32;
    pfd.cDepthBits = 24;
    int pf = ChoosePixelFormat(g_dc, &pfd);
    if (!pf || !SetPixelFormat(g_dc, pf, &pfd)) return 1;
    g_rc = wglCreateContext(g_dc);
    if (!g_rc || !wglMakeCurrent(g_dc, g_rc)) return 1;

    buildSphere();
    buildFont();
    g_swarmThread = std::thread(swarmLoop);
    // optional command line: gol3d.exe <1-9> starts on that preset
    int startSlot = (cmdLine && cmdLine[0] >= '1' && cmdLine[0] < '1' + kNumSlots) ? cmdLine[0] - '1' : 0;
    selectPreset(startSlot);
    updateTitle();
    if (cmdLine) {  // scripted screenshots
        std::istringstream in(cmdLine);
        std::string tok;
        while (in >> tok) {
            if (tok == "--shots") {
                in >> g_shotPrefix;
                while (in >> tok) {
                    Shot s{};
                    if (std::sscanf(tok.c_str(), "%lf:%f:%f:%f", &s.t, &s.dist, &s.yaw, &s.pitch) == 4) g_shots.push_back(s);
                }
            }
        }
    }
    const auto launchTime = std::chrono::steady_clock::now();

    using clock = std::chrono::steady_clock;
    auto last = clock::now();
    auto lastTitle = last;
    MSG msg;
    for (;;) {
        while (PeekMessageA(&msg, nullptr, 0, 0, PM_REMOVE)) {
            if (msg.message == WM_QUIT) goto done;
            TranslateMessage(&msg);
            DispatchMessageA(&msg);
        }
        auto now = clock::now();
        g_acc += std::chrono::duration<double, std::milli>(now - last).count();
        last = now;
        if (!g_paused) {
            if (g_acc >= g_stepMs) { if (!g_swarmMode) simStep(); g_acc = 0; }  // the swarm steps on its own thread
        } else {
            g_acc = 0;
        }
        if (now - lastTitle > std::chrono::milliseconds(250)) { updateTitle(); lastTitle = now; }
        if (g_shotIdx < g_shots.size() && !g_shotArmed &&
            std::chrono::duration<double>(now - launchTime).count() >= g_shots[g_shotIdx].t) {
            g_dist = g_shots[g_shotIdx].dist; g_yaw = g_shots[g_shotIdx].yaw; g_pitch = g_shots[g_shotIdx].pitch;
            g_shotArmed = true;
            g_shotWait = 3;  // let a couple of frames render with the new camera first
        }
        render();
    }
done:
    g_quit = true;
    if (g_swarmThread.joinable()) g_swarmThread.join();
    wglMakeCurrent(nullptr, nullptr);
    wglDeleteContext(g_rc);
    ReleaseDC(g_hwnd, g_dc);
    return 0;
}
