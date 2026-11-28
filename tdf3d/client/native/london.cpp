// Traffic on a network of lanes, for the real London map. Freestanding C++ for
// WebAssembly: no standard library, no allocation. The lanes are passed in from
// JavaScript, and each car is a row of doubles that it reads directly.
#include <stdint.h>

#define EXPORT(name) extern "C" __attribute__((export_name(#name)))

namespace {

inline double fabs_(double v) { return __builtin_fabs(v); }
inline double floor_(double v) { return __builtin_floor(v); }
inline double sqrt_(double v) { return __builtin_sqrt(v); }
inline double min_(double a, double b) { return a < b ? a : b; }
inline double max_(double a, double b) { return a > b ? a : b; }
inline double hypot_(double x, double z) { return sqrt_(x * x + z * z); }

constexpr double ACCEL = 3, DECEL = 6, TURNING = 7, NOSE = 2, BUS_HALF = 5, INF = __builtin_inf();
constexpr double PATIENCE = 6;   // seconds at a junction before going anyway
constexpr double HOPELESS = 40;  // seconds stuck before being taken away
constexpr int BUS_EVERY = 14;
double GREEN_FOR = 18, AMBER_FOR = 3, CLEAR_FOR = 3;
enum Colour { GREEN, AMBER, RED };

// The same cycle as signals.js. left: seconds of the current colour remaining.
Colour signal(int light, double time, double &left) {
  const double half = GREEN_FOR + CLEAR_FOR, cycle = half * 2;
  const int controller = light / 2, phase = light % 2;
  double t = time + (controller & 1) * half + (controller % 7) * 3.0 + phase * half;
  t -= __builtin_trunc(t / cycle) * cycle;
  if (t < GREEN_FOR - AMBER_FOR) { left = GREEN_FOR - t; return GREEN; }
  if (t < GREEN_FOR) { left = GREEN_FOR - t; return AMBER; }
  left = cycle - t;
  return RED;
}

constexpr int MAX_LANES = 24000, MAX_POINTS = 120000, MAX_NODES = 12000;
constexpr int MAX_CARS = 1024, MAX_NEXT = 8, MAX_OBSTACLES = 256;

// light: which traffic light stops cars at its end (controller * 2 + phase), or -1.
struct Lane { int start, count, node, nexts, next[MAX_NEXT]; double length, speed; int light; };
Lane lanes[MAX_LANES];
double points[MAX_POINTS * 2], along[MAX_POINTS];  // along: distance to each point
double nodes[MAX_NODES * 2];
int lane_count, point_count;

// Which lanes the cars now crossing each junction came from.
int holders[MAX_NODES], held_from[MAX_NODES];

// The order of these fields is mirrored in london-sim.js.
struct Car {
  double id, x, z, hx, hz, speed, half, shade, halted;  // halted: not to move again
  // private
  double lane, s, next, turning, ts, tlen, ax, az, bx, bz, cx, cz, waited, node, blocked;
};
Car pool[MAX_CARS];
int32_t cars[MAX_CARS];
int free_slots[MAX_CARS], free_count, car_count;

// halfL > 0: a vehicle of that size heading (hx, hz). halfL < 0: just another
// part of one, for cars to stop at. 0: a circle.
struct Obstacle { double x, z, r, vx, vz, hx, hz, halfL, halfW; };
constexpr double MOVING = 0.7;  // m/s above which a vehicle is something to get out of the way of
Obstacle obstacles[MAX_OBSTACLES];

uint32_t rng_state;
double next_id, now, target, spawn_near, spawn_far, keep_far;
bool filled;

double random_() {  // mulberry32
  rng_state += 0x6d2b79f5u;
  uint32_t t = rng_state;
  t = (t ^ (t >> 15)) * (t | 1u);
  t ^= t + (t ^ (t >> 7)) * (t | 61u);
  return static_cast<double>(t ^ (t >> 14)) / 4294967296.0;
}
int pick(int n) { return static_cast<int>(floor_(random_() * n)); }

// Position and heading `s` metres along a lane.
void on_lane(const Lane &lane, double s, double &x, double &z, double &hx, double &hz) {
  int low = lane.start, high = lane.start + lane.count - 1;
  while (high - low > 1) {
    const int mid = (low + high) / 2;
    if (along[mid] <= s) low = mid;
    else high = mid;
  }
  const double span = along[high] - along[low];
  const double t = span > 1e-9 ? max_(0, min_(1, (s - along[low]) / span)) : 0;
  const double dx = points[high * 2] - points[low * 2], dz = points[high * 2 + 1] - points[low * 2 + 1];
  const double d = hypot_(dx, dz);
  x = points[low * 2] + dx * t;
  z = points[low * 2 + 1] + dz * t;
  if (d > 1e-9) {
    hx = dx / d;
    hz = dz / d;
  }
}

// The curve across a junction, from the end of one lane, bent towards the
// junction, to the start of the next.
void place(Car &car) {
  if (car.turning == 0) {
    on_lane(lanes[static_cast<int>(car.lane)], car.s, car.x, car.z, car.hx, car.hz);
    return;
  }
  const double t = max_(0, min_(1, car.ts / car.tlen)), u = 1 - t;
  car.x = u * u * car.ax + 2 * u * t * car.bx + t * t * car.cx;
  car.z = u * u * car.az + 2 * u * t * car.bz + t * t * car.cz;
  const double dx = u * (car.bx - car.ax) + t * (car.cx - car.bx);
  const double dz = u * (car.bz - car.az) + t * (car.cz - car.bz);
  const double d = hypot_(dx, dz);
  if (d > 1e-6) {
    car.hx = dx / d;
    car.hz = dz / d;
  }
}

void release(Car &car) {
  if (car.node < 0) return;
  holders[static_cast<int>(car.node)]--;
  car.node = -1;
}
bool may_cross(const Car &car, int node) {
  return holders[node] <= 0 || held_from[node] == static_cast<int>(car.lane);
}
void hold(Car &car, int node) {
  holders[node]++;
  held_from[node] = static_cast<int>(car.lane);
  car.node = node;
}

int choose(int lane) { return lanes[lane].nexts ? lanes[lane].next[pick(lanes[lane].nexts)] : -1; }

// ---- cars by position ----
constexpr int BUCKETS = 4096;
constexpr double CELL = 24;
int head[BUCKETS], chain[MAX_CARS];
int bucket(int i, int j) {
  return static_cast<int>((static_cast<uint32_t>(i) * 73856093u ^ static_cast<uint32_t>(j) * 19349663u) % BUCKETS);
}
void index_cars() {
  for (int b = 0; b < BUCKETS; b++) head[b] = -1;
  for (int n = 0; n < car_count; n++) {
    const int slot = cars[n];
    const int b = bucket(static_cast<int>(floor_(pool[slot].x / CELL)), static_cast<int>(floor_(pool[slot].z / CELL)));
    chain[slot] = head[b];
    head[b] = slot;
  }
}
template <class F>
void around(double x, double z, F f) {
  const int i = static_cast<int>(floor_(x / CELL)), j = static_cast<int>(floor_(z / CELL));
  for (int a = i - 1; a <= i + 1; a++)
    for (int b = j - 1; b <= j + 1; b++)
      for (int slot = head[bucket(a, b)]; slot >= 0; slot = chain[slot]) f(slot);
}

// Where the people walking in a road are, gathered before the cars move.
constexpr int MAX_EXPOSED = 1024;
double exposed_x[MAX_EXPOSED], exposed_z[MAX_EXPOSED];
int exposed_count;

// How far this car can go before something is in its way.
double clear_ahead(int slot, int obstacle_count) {
  const Car &car = pool[slot];
  double free = INF;
  around(car.x, car.z, [&](int o) {
    if (o == slot) return;
    const Car &other = pool[o];
    const double facing = other.hx * car.hx + other.hz * car.hz;
    if (facing < -0.3) return;  // coming the other way, in its own lane
    const double dx = other.x - car.x, dz = other.z - car.z;
    const double ahead = dx * car.hx + dz * car.hz;
    if (ahead <= 0 || ahead > 30) return;
    if (fabs_(dz * car.hx - dx * car.hz) > 2.2) return;
    // Of two crossing, only one gives way, or both would wait for ever.
    if (facing < 0.7 && other.id > car.id && other.speed < 0.5) return;
    free = min_(free, ahead - car.half - other.half - 1);
  });
  for (int n = 0; n < obstacle_count; n++) {
    const double dx = obstacles[n].x - car.x, dz = obstacles[n].z - car.z;
    const double ahead = dx * car.hx + dz * car.hz;
    if (ahead <= 0 || ahead > 30) continue;
    if (fabs_(dz * car.hx - dx * car.hz) > obstacles[n].r + 1.1) continue;
    free = min_(free, ahead - car.half - obstacles[n].r - 1);
  }
  // Brake for people crossing.
  for (int n = 0; n < exposed_count; n++) {
    const double dx = exposed_x[n] - car.x, dz = exposed_z[n] - car.z;
    if (fabs_(dx) > 26 || fabs_(dz) > 26) continue;
    const double ahead = dx * car.hx + dz * car.hz;
    if (ahead <= 0 || ahead > 26 || fabs_(dz * car.hx - dx * car.hz) > 2.2) continue;
    free = min_(free, ahead - car.half - 1.4);
  }
  return max_(0, free);
}

void step_car(int slot, double dt, int obstacle_count) {
  Car &car = pool[slot];
  const Lane &lane = lanes[static_cast<int>(car.lane)];
  double free = clear_ahead(slot, obstacle_count);
  const double blocked_by_traffic = free;

  // Stop at a red light, and at amber with room to.
  bool stopped = false;
  if (car.turning == 0 && lane.light >= 0 && car.node < 0) {
    double remaining;
    const Colour colour = signal(lane.light, now, remaining);
    const double left = lane.length - car.s;
    if (colour == RED || (colour == AMBER && left > car.speed * car.speed / (2 * DECEL) + 1)) {
      stopped = true;
      free = min_(free, max_(0, left - max_(0, car.half - NOSE)));
    }
  }

  if (car.turning == 0 && !stopped) {
    const double left = lane.length - car.s;
    if (car.node < 0 && left < 12) {
      if (may_cross(car, lane.node) || car.waited > PATIENCE) hold(car, lane.node);
      else free = min_(free, max_(0, left - max_(0, car.half - NOSE)));
    }
  }

  double limit = car.turning != 0 ? min_(TURNING, lane.speed) : lane.speed;
  if (car.half > NOSE) limit = min_(limit, 9);
  if (car.halted != 0) limit = 0;
  car.speed = min_(min_(car.speed + ACCEL * dt, limit), sqrt_(2 * DECEL * free));
  car.waited = car.speed < 0.3 ? car.waited + dt : 0;
  car.blocked = car.speed < 0.3 && blocked_by_traffic < 1 ? car.blocked + dt : 0;
  // Wedged against one another: creep through rather than wait for ever.
  if (car.blocked > 2 * PATIENCE && !stopped && car.halted == 0) car.speed = 1.5;

  double move = car.speed * dt;
  if (car.turning != 0) {
    car.ts += move;
    if (car.ts >= car.tlen) {
      car.turning = 0;
      car.s = car.ts - car.tlen;
      car.lane = car.next;
      car.next = choose(static_cast<int>(car.lane));
      release(car);
    }
  } else {
    car.s += move;
    if (car.s >= lane.length) {
      const int onward = static_cast<int>(car.next);
      if (onward < 0 || stopped || (car.node < 0 && !may_cross(car, lane.node) && car.waited <= PATIENCE)) {
        car.s = lane.length;
        car.speed = 0;
      } else {
        if (car.node < 0) hold(car, lane.node);
        const Lane &to = lanes[onward];
        const int last = lane.start + lane.count - 1;
        car.ax = points[last * 2];
        car.az = points[last * 2 + 1];
        car.cx = points[to.start * 2];
        car.cz = points[to.start * 2 + 1];
        car.bx = nodes[lane.node * 2];
        car.bz = nodes[lane.node * 2 + 1];
        // Straight on past a side turning: don't swing in towards the middle.
        const double mx = (car.ax + car.cx) / 2, mz = (car.az + car.cz) / 2;
        if (hypot_(car.bx - mx, car.bz - mz) < 4) {
          car.bx = mx;
          car.bz = mz;
        }
        const double chord = hypot_(car.cx - car.ax, car.cz - car.az);
        const double legs = hypot_(car.bx - car.ax, car.bz - car.az) + hypot_(car.cx - car.bx, car.cz - car.bz);
        car.tlen = max_(0.05, (chord + legs) / 2);
        car.ts = car.s - lane.length;
        car.turning = 1;
      }
    }
  }
  place(car);
}

void remove_at(int index) {
  const int slot = cars[index];
  release(pool[slot]);
  free_slots[free_count++] = slot;
  for (int n = index; n + 1 < car_count; n++) cars[n] = cars[n + 1];
  car_count--;
}

bool car_within(double x, double z, double distance) {
  for (int n = 0; n < car_count; n++)
    if (hypot_(pool[cars[n]].x - x, pool[cars[n]].z - z) < distance) return true;
  return false;
}

void spawn(double fx, double fz, double near, int obstacle_count) {
  if (!lane_count || !free_count) return;
  const int l = pick(lane_count);
  const Lane &lane = lanes[l];
  // Longer lanes are chosen more, so that cars are spread evenly along the road.
  if (random_() * 80 > lane.length) return;
  Car car{};
  car.half = static_cast<int>(next_id) % BUS_EVERY == 0 ? BUS_HALF : NOSE;
  if (lane.length < car.half) return;
  car.s = random_() * lane.length;
  car.lane = l;
  car.node = -1;
  car.hx = 1;
  place(car);
  const double away = hypot_(car.x - fx, car.z - fz);
  if (away < near || away > spawn_far) return;
  if (car_within(car.x, car.z, 8 + car.half * 1.5)) return;
  for (int n = 0; n < obstacle_count; n++)
    if (hypot_(obstacles[n].x - car.x, obstacles[n].z - car.z) < 20) return;
  car.id = next_id++;
  car.shade = random_();
  car.next = choose(l);
  if (car.next < 0) return;
  car.speed = lane.speed / 2;
  const int slot = free_slots[--free_count];
  pool[slot] = car;
  cars[car_count++] = slot;
}

// ---- people on the pavements ----
constexpr int MAX_PATHS = 90000, MAX_PATH_POINTS = 260000, MAX_PEDS = 4096, MAX_ONWARD = 6;
constexpr double PERSONAL = 0.7, SIDESTEP = 0.9, REACT = 0.35, PANIC = 6, RUN = 4.2, FORGET = 150;

// A path is walked either way. onward[d]: where to go on after walking it in
// direction d, each as path * 2 + direction. light: the traffic it crosses, or -1.
// exposed: it lies in a road, so drivers brake for people on it.
struct Path { int start, count, light, onwards[2], onward[2][MAX_ONWARD]; double length; bool crossing, exposed; };
Path paths[MAX_PATHS];
double walk_points[MAX_PATH_POINTS * 2];
int path_count, walk_point_count;

// The order of these fields is mirrored in london-sim.js. down: 0 on their feet,
// 1 knocked over, 2 down and not getting up.
struct Ped {
  double id, x, z, hx, hz, pace, stride, shade, walking, hp, down, exposed;
  // private
  double way, s, ox, oz, panic, tx, tz;
};
Ped people[MAX_PEDS];
int32_t peds[MAX_PEDS];
int free_peds[MAX_PEDS], free_ped_count, ped_count;
double ped_target, ped_near, ped_far, ped_keep;
bool peds_filled;

// Where someone `s` metres along a way is, and which way they face.
void on_path(int way, double s, double &x, double &z, double &hx, double &hz) {
  const Path &path = paths[way / 2];
  const bool back = way % 2;
  double left = back ? path.length - s : s;
  int n = path.start;
  const int last = path.start + path.count - 1;
  double step = 0, dx = 0, dz = 0;
  for (; n < last; n++) {
    dx = walk_points[n * 2 + 2] - walk_points[n * 2];
    dz = walk_points[n * 2 + 3] - walk_points[n * 2 + 1];
    step = hypot_(dx, dz);
    if (left <= step || n == last - 1) break;
    left -= step;
  }
  const double t = step > 1e-9 ? max_(0, min_(1, left / step)) : 0;
  x = walk_points[n * 2] + dx * t;
  z = walk_points[n * 2 + 1] + dz * t;
  if (step > 1e-9) {
    hx = (back ? -dx : dx) / step;
    hz = (back ? -dz : dz) / step;
  }
}

int next_way(const Ped &ped) {
  const int way = static_cast<int>(ped.way);
  const Path &path = paths[way / 2];
  const int d = way % 2, n = path.onwards[d];
  if (!n) return way ^ 1;
  if (ped.panic > 0) {  // away from whatever it is
    int best = path.onward[d][0];
    double furthest = -1;
    for (int k = 0; k < n; k++) {
      const int to = path.onward[d][k];
      const Path &p = paths[to / 2];
      const int end = to % 2 ? p.start : p.start + p.count - 1;
      const double away = hypot_(walk_points[end * 2] - ped.tx, walk_points[end * 2 + 1] - ped.tz);
      if (away > furthest) {
        furthest = away;
        best = to;
      }
    }
    return best;
  }
  // Mostly stay on the same side of the road.
  int along[MAX_ONWARD], m = 0;
  for (int k = 0; k < n; k++)
    if (!paths[path.onward[d][k] / 2].crossing) along[m++] = path.onward[d][k];
  if (m && random_() < 0.8) return along[pick(m)];
  return path.onward[d][pick(n)];
}

// People by position, so that each can see who is near.
constexpr int PED_BUCKETS = 8192;
constexpr double PED_CELL = 4;
int ped_head[PED_BUCKETS], ped_chain[MAX_PEDS];
int ped_bucket(int i, int j) {
  return static_cast<int>((static_cast<uint32_t>(i) * 73856093u ^ static_cast<uint32_t>(j) * 19349663u) % PED_BUCKETS);
}
void index_peds() {
  for (int b = 0; b < PED_BUCKETS; b++) ped_head[b] = -1;
  for (int n = 0; n < ped_count; n++) {
    const int slot = peds[n];
    if (people[slot].down != 0) continue;
    const int b = ped_bucket(static_cast<int>(floor_(people[slot].x / PED_CELL)),
                             static_cast<int>(floor_(people[slot].z / PED_CELL)));
    ped_chain[slot] = ped_head[b];
    ped_head[b] = slot;
  }
}

// Keep left to pass, and never stand in the same spot. Returns true if moved.
bool give_room(Ped &ped, int slot, double x, double z, double dt, bool walking) {
  bool moved = false;
  const int i = static_cast<int>(floor_((x + ped.ox) / PED_CELL)), j = static_cast<int>(floor_((z + ped.oz) / PED_CELL));
  for (int a = i - 1; a <= i + 1; a++)
    for (int b = j - 1; b <= j + 1; b++)
      for (int o = ped_head[ped_bucket(a, b)]; o >= 0; o = ped_chain[o]) {
        if (o == slot) continue;
        const Ped &other = people[o];
        double dx = x + ped.ox - other.x, dz = z + ped.oz - other.z;
        const double d = hypot_(dx, dz);
        if (d > 2.2) continue;
        const double ahead = -(dx * ped.hx + dz * ped.hz);
        const double across = fabs_(dz * ped.hx - dx * ped.hz);
        if (walking && ahead > 0 && across < 0.8) {
          ped.ox += ped.hz * SIDESTEP * dt;
          ped.oz -= ped.hx * SIDESTEP * dt;
          moved = true;
        }
        if (d >= PERSONAL) continue;
        if (d < 1e-3) {
          dx = ped.id < other.id ? 1 : -1;
          dz = 0;
        } else {
          dx /= d;
          dz /= d;
        }
        ped.ox += dx * (PERSONAL - d) / 2;
        ped.oz += dz * (PERSONAL - d) / 2;
        moved = true;
      }
  return moved;
}

// An obstacle as a vehicle: its heading and size. Anything moving counts.
bool as_vehicle(const Obstacle &o, double v, double &hx, double &hz, double &length, double &width) {
  if (o.halfL > 0) {
    hx = o.hx;
    hz = o.hz;
    length = o.halfL;
    width = o.halfW;
    return true;
  }
  if (o.halfL < 0 || v < MOVING) return false;
  hx = o.vx / v;
  hz = o.vz / v;
  length = width = o.r;
  return true;
}

// Is a moving vehicle bearing down on them? If so, (ex, ez) is the quickest way
// out of its path. They take a moment to react, then run.
bool vehicle_coming(Ped &ped, int obstacle_count, double &ex, double &ez) {
  for (int n = 0; n < obstacle_count; n++) {
    const Obstacle &o = obstacles[n];
    const double v = hypot_(o.vx, o.vz);
    double hx, hz, length, width;
    if (v < MOVING || !as_vehicle(o, v, hx, hz, length, width)) continue;
    const double dx = ped.x - o.x, dz = ped.z - o.z;
    const double ahead = (dx * o.vx + dz * o.vz) / v;
    const double across = (dz * o.vx - dx * o.vz) / v;
    if (ahead < -length || ahead > v * 1.2 + length + 3 || fabs_(across) > width + 1.2) continue;
    ped.panic = ped.panic > 0 ? max_(ped.panic, PANIC - REACT) : PANIC;
    ped.tx = o.x;
    ped.tz = o.z;
    if (ped.panic > PANIC - REACT) return false;
    const double side = across < 0 ? -1 : 1;
    ex = -o.vz / v * side;
    ez = o.vx / v * side;
    return true;
  }
  return false;
}

void step_ped(int slot, double dt, int obstacle_count) {
  Ped &ped = people[slot];
  if (ped.down != 0) return;
  if (ped.panic > 0) ped.panic = max_(0, ped.panic - dt);
  double escape_x = 0, escape_z = 0;
  const bool escaping = vehicle_coming(ped, obstacle_count, escape_x, escape_z);
  const bool running = ped.panic > 0 && ped.panic <= PANIC - REACT;
  int way = static_cast<int>(ped.way);
  const Path *path = &paths[way / 2];
  // Running towards it: turn round.
  if (running && (ped.tx - ped.x) * ped.hx + (ped.tz - ped.z) * ped.hz > 0) {
    way ^= 1;
    ped.way = way;
    ped.s = max_(0, path->length - ped.s);
  }
  bool walking = true;
  // At the kerb, wait until the traffic to be crossed has its red light.
  if (path->light >= 0 && ped.s == 0 && !running) {
    double left;
    walking = signal(path->light, now, left) == RED && left > path->length / ped.pace * 0.6;
  }
  const double pace = running ? RUN : ped.pace;
  if (escaping) walking = true;
  if (walking) {
    if (!escaping) ped.s += pace * dt;
    ped.stride += (escaping ? RUN : pace) * dt * 3;
  }
  ped.walking = walking;
  if (ped.s >= path->length) {
    const int to = next_way(ped);
    ped.s = 0;
    ped.way = to;
    way = to;
    path = &paths[way / 2];
  }
  double x, z;
  on_path(way, ped.s, x, z, ped.hx, ped.hz);
  // Step round each other, the player and anything standing about.
  bool pushed = give_room(ped, slot, x, z, dt, walking);
  // Out of the way of anything coming, at a run.
  if (escaping) {
    ped.ox += escape_x * RUN * dt;
    ped.oz += escape_z * RUN * dt;
    ped.hx = escape_x;
    ped.hz = escape_z;
    pushed = true;
  }
  // Step round people and standing vehicles (vehicles no faster than a run).
  const double most = RUN * dt;
  for (int n = 0; n < obstacle_count; n++) {
    const Obstacle &o = obstacles[n];
    const double v = hypot_(o.vx, o.vz);
    if (o.halfL < 0 || v >= MOVING) continue;  // moving ones are seen to above
    double dx = x + ped.ox - o.x, dz = z + ped.oz - o.z;
    if (o.halfL > 0) {
      const double ahead = dx * o.hx + dz * o.hz;
      const double across = dz * o.hx - dx * o.hz;
      const double over_ahead = o.halfL + 0.35 - fabs_(ahead);
      const double over_across = o.halfW + 0.35 - fabs_(across);
      if (over_ahead <= 0 || over_across <= 0) continue;
      if (over_ahead < over_across) {
        const double way = (ahead < 0 ? -1 : 1) * min_(over_ahead, most);
        ped.ox += o.hx * way;
        ped.oz += o.hz * way;
      } else {
        const double way = (across < 0 ? -1 : 1) * min_(over_across, most);
        ped.ox -= o.hz * way;
        ped.oz += o.hx * way;
      }
      pushed = true;
      continue;
    }
    const double d = hypot_(dx, dz), reach = o.r + 0.5;
    if (d >= reach) continue;
    if (d < 1e-3) {
      dx = -ped.hz;
      dz = ped.hx;
    } else {
      dx /= d;
      dz /= d;
    }
    ped.ox += dx * (reach - d);
    ped.oz += dz * (reach - d);
    pushed = true;
  }
  // Drift back to the pavement, no faster than walking.
  const double strayed = hypot_(ped.ox, ped.oz);
  if (!pushed && strayed > 0) {
    const double back = min_(strayed * 0.8, ped.pace) * dt;
    ped.ox -= ped.ox / strayed * back;
    ped.oz -= ped.oz / strayed * back;
  }
  ped.x = x + ped.ox;
  ped.z = z + ped.oz;
  ped.exposed = path->exposed ? 1 : 0;
}

int new_ped() {
  if (!free_ped_count) return -1;
  const int slot = free_peds[--free_ped_count];
  people[slot] = Ped{};
  people[slot].id = next_id++;
  people[slot].hp = 100;
  people[slot].pace = 1.3 + random_() * 0.5;
  people[slot].stride = random_() * 6;
  people[slot].shade = random_();
  people[slot].hx = 1;
  peds[ped_count++] = slot;
  return slot;
}
void remove_ped(int index) {
  free_peds[free_ped_count++] = peds[index];
  for (int n = index; n + 1 < ped_count; n++) peds[n] = peds[n + 1];
  ped_count--;
}

void spawn_ped(double fx, double fz, double near) {
  if (!path_count) return;
  const int p = pick(path_count);
  const Path &path = paths[p];
  if (path.crossing || random_() * 40 > path.length) return;
  const double s = random_() * path.length;
  double x, z, hx = 1, hz = 0;
  on_path(p * 2, s, x, z, hx, hz);
  const double away = hypot_(x - fx, z - fz);
  if (away < near || away > ped_far) return;
  const int slot = new_ped();
  if (slot < 0) return;
  Ped &ped = people[slot];
  ped.way = p * 2 + pick(2);
  ped.s = ped.way == p * 2 ? s : path.length - s;
  ped.x = x;
  ped.z = z;
  ped.walking = 1;
}

void gather_exposed() {
  exposed_count = 0;
  for (int n = 0; n < ped_count && exposed_count < MAX_EXPOSED; n++) {
    const Ped &ped = people[peds[n]];
    // Someone waiting at the kerb has not stepped out.
    if (ped.down != 0 || ped.walking == 0 || !paths[static_cast<int>(ped.way) / 2].exposed) continue;
    exposed_x[exposed_count] = ped.x;
    exposed_z[exposed_count++] = ped.z;
  }
}

void step_peds(double dt, double fx, double fz, int obstacle_count) {
  index_peds();
  for (int n = ped_count - 1; n >= 0; n--) {
    const Ped &ped = people[peds[n]];
    const double away = hypot_(ped.x - fx, ped.z - fz);
    // Bodies are cleared away once the player has left them.
    if (away > ped_keep || (ped.down != 0 && away > FORGET)) remove_ped(n);
    else step_ped(peds[n], dt, obstacle_count);
  }
  const int wanted = static_cast<int>(ped_target);
  if (ped_count > wanted + 32) remove_ped(ped_count - 1);
  // Few of the whole map's pavements are near, so it takes many tries.
  const int tries = peds_filled ? 200 : 100 * (wanted - ped_count);
  for (int n = 0; n < tries && ped_count < wanted; n++) spawn_ped(fx, fz, peds_filled ? ped_near : 0);
  peds_filled = true;
}

}  // namespace

EXPORT(init)
void init(uint32_t seed) {
  rng_state = seed;
  next_id = 1;
  lane_count = point_count = car_count = 0;
  filled = false;
  now = 0;
  path_count = walk_point_count = ped_count = 0;
  peds_filled = false;
  free_ped_count = MAX_PEDS;
  for (int n = 0; n < MAX_PEDS; n++) free_peds[n] = MAX_PEDS - 1 - n;
  free_count = MAX_CARS;
  for (int n = 0; n < MAX_CARS; n++) free_slots[n] = MAX_CARS - 1 - n;
  for (int n = 0; n < MAX_NODES; n++) holders[n] = 0;
}

EXPORT(set_node) void set_node(int n, double x, double z) {
  if (n >= MAX_NODES) return;
  nodes[n * 2] = x;
  nodes[n * 2 + 1] = z;
}

// A lane is added by adding it, then its points in order, then where it leads.
EXPORT(add_lane) int add_lane(int node, double speed, int light) {
  if (lane_count >= MAX_LANES || node >= MAX_NODES) return -1;
  lanes[lane_count] = {point_count, 0, node, 0, {}, 0, speed, light};
  return lane_count++;
}
EXPORT(add_point) void add_point(double x, double z) {
  if (point_count >= MAX_POINTS || !lane_count) return;
  Lane &lane = lanes[lane_count - 1];
  points[point_count * 2] = x;
  points[point_count * 2 + 1] = z;
  if (lane.count) lane.length += hypot_(x - points[point_count * 2 - 2], z - points[point_count * 2 - 1]);
  along[point_count] = lane.length;
  lane.count++;
  point_count++;
}
EXPORT(add_next) void add_next(int lane, int next) {
  if (lane < lane_count && lanes[lane].nexts < MAX_NEXT) lanes[lane].next[lanes[lane].nexts++] = next;
}

// count: how many cars to keep about. They arrive between near and far metres
// from the focus, and go beyond keep.
EXPORT(set_limits) void set_limits(double count, double near, double far, double keep) {
  target = count < MAX_CARS ? count : MAX_CARS;
  spawn_near = near;
  spawn_far = far;
  keep_far = keep;
}

EXPORT(step)
void step(double dt, double fx, double fz, int obstacle_count) {
  if (obstacle_count > MAX_OBSTACLES) obstacle_count = MAX_OBSTACLES;
  now += dt;
  gather_exposed();
  index_cars();
  for (int n = car_count - 1; n >= 0; n--) {
    Car &car = pool[cars[n]];
    const double away = hypot_(car.x - fx, car.z - fz);
    if (away > keep_far || car_count > target + 8 || (car.waited > HOPELESS && car.halted == 0 && away > 40)) remove_at(n);
    else step_car(cars[n], dt, obstacle_count);
  }
  index_cars();
  const int wanted = static_cast<int>(target);
  const int tries = filled ? 40 : 40 * (wanted - car_count);
  for (int n = 0; n < tries && car_count < wanted; n++)
    spawn(fx, fz, filled ? spawn_near : 12, obstacle_count);
  filled = true;
  step_peds(dt, fx, fz, obstacle_count);
}

EXPORT(set_signals) void set_signals(double green, double amber, double clear) {
  GREEN_FOR = green;
  AMBER_FOR = amber;
  CLEAR_FOR = clear;
}
EXPORT(light_colour) int light_colour(int light) {
  double left;
  return signal(light, now, left);
}

// A path is added by adding it, then its points in order, then where it leads.
EXPORT(add_path) int add_path(int light, int crossing, int exposed) {
  if (path_count >= MAX_PATHS) return -1;
  paths[path_count] = {walk_point_count, 0, light, {0, 0}, {}, 0, crossing != 0, exposed != 0};
  return path_count++;
}
EXPORT(add_path_point) void add_path_point(double x, double z) {
  if (walk_point_count >= MAX_PATH_POINTS || !path_count) return;
  Path &path = paths[path_count - 1];
  walk_points[walk_point_count * 2] = x;
  walk_points[walk_point_count * 2 + 1] = z;
  if (path.count) path.length += hypot_(x - walk_points[walk_point_count * 2 - 2], z - walk_points[walk_point_count * 2 - 1]);
  path.count++;
  walk_point_count++;
}
EXPORT(add_onward) void add_onward(int path, int direction, int way) {
  if (path < path_count && paths[path].onwards[direction] < MAX_ONWARD)
    paths[path].onward[direction][paths[path].onwards[direction]++] = way;
}
EXPORT(paths_length) int paths_length() { return path_count; }

EXPORT(set_ped_limits) void set_ped_limits(double count, double near, double far, double keep) {
  ped_target = count < MAX_PEDS - 64 ? count : MAX_PEDS - 64;
  ped_near = near;
  ped_far = far;
  ped_keep = keep;
}
EXPORT(halt) void halt(double id) {
  for (int n = 0; n < car_count; n++)
    if (pool[cars[n]].id == id) pool[cars[n]].halted = 1;
}
EXPORT(remove_ped_id) void remove_ped_id(double id) {
  for (int n = 0; n < ped_count; n++)
    if (people[peds[n]].id == id) {
      remove_ped(n);
      return;
    }
}
EXPORT(clear_peds) void clear_peds() {
  while (ped_count) remove_ped(ped_count - 1);
  peds_filled = false;
}

Ped *find_ped(double id) {
  for (int n = 0; n < ped_count; n++)
    if (people[peds[n]].id == id) return &people[peds[n]];
  return nullptr;
}
EXPORT(knock) void knock(double id) {
  if (Ped *ped = find_ped(id)) ped->down = ped->down == 2 ? 2 : 1;
}
// Back on their feet where they lie (x, z), to walk back to the pavement.
EXPORT(get_up) void get_up(double id, double x, double z) {
  Ped *ped = find_ped(id);
  if (!ped || ped->down != 1) return;
  double px, pz, hx = ped->hx, hz = ped->hz;
  on_path(static_cast<int>(ped->way), ped->s, px, pz, hx, hz);
  if (hypot_(x - px, z - pz) > 8) {  // too far to find the way back
    ped->down = 2;
    return;
  }
  ped->ox = x - px;
  ped->oz = z - pz;
  ped->x = x;
  ped->z = z;
  ped->down = 0;
}
// A driver thrown out of their car: down at (x, z) and staying there.
EXPORT(drop_driver) double drop_driver(double x, double z, double hx, double hz, double shade) {
  const int slot = new_ped();
  if (slot < 0) return 0;
  Ped &ped = people[slot];
  ped.x = x;
  ped.z = z;
  ped.hx = hx;
  ped.hz = hz;
  ped.shade = shade;
  ped.down = 2;
  return ped.id;
}
// Frighten everyone within `reach` of (x, z).
EXPORT(alarm) void alarm(double x, double z, double reach) {
  for (int n = 0; n < ped_count; n++) {
    Ped &ped = people[peds[n]];
    if (ped.down != 0 || hypot_(ped.x - x, ped.z - z) >= reach) continue;
    ped.panic = ped.panic > 0 ? max_(ped.panic, PANIC - REACT) : PANIC;
    ped.tx = x;
    ped.tz = z;
  }
}
EXPORT(ped_data) Ped *ped_data() { return people; }
EXPORT(ped_stride) int ped_stride() { return sizeof(Ped) / sizeof(double); }
EXPORT(ped_list) int32_t *ped_list() { return peds; }
EXPORT(peds_length) int peds_length() { return ped_count; }
EXPORT(max_peds) int max_peds() { return MAX_PEDS; }

EXPORT(remove_car) void remove_car(double id) {
  for (int n = 0; n < car_count; n++)
    if (pool[cars[n]].id == id) {
      remove_at(n);
      return;
    }
}
EXPORT(clear) void clear() {
  while (car_count) remove_at(car_count - 1);
  filled = false;
}

EXPORT(car_data) Car *car_data() { return pool; }
EXPORT(car_stride) int car_stride() { return sizeof(Car) / sizeof(double); }
EXPORT(car_list) int32_t *car_list() { return cars; }
EXPORT(cars_length) int cars_length() { return car_count; }
EXPORT(obstacle_data) Obstacle *obstacle_data() { return obstacles; }
EXPORT(obstacle_capacity) int obstacle_capacity() { return MAX_OBSTACLES; }
EXPORT(lanes_length) int lanes_length() { return lane_count; }
EXPORT(max_cars) int max_cars() { return MAX_CARS; }
