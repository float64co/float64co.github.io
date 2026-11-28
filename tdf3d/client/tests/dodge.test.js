// People get out of a vehicle's way on their own legs: never shoved or teleported.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createTrafficSim } from '../src/traffic-sim.js';
import { createLondonTrafficSim } from '../src/london-traffic-sim.js';
import { londonMap } from '../src/maps/london.js';

const DT = 1 / 60;
const RUN = 4.2;
const london = londonMap(JSON.parse(readFileSync(new URL('../public/london/map.json', import.meta.url))));
const start = { x: london.start.x, z: london.start.z };

const cities = {
  'the square city': () => [createTrafficSim(3), { x: 0, z: 0 }],
  London: () => [createLondonTrafficSim(london.network, { signals: london.signals, walks: london.walks }, 3), start],
};

for (const [name, make] of Object.entries(cities)) {
  for (const speed of [4, 9, 16]) {
    test(`in ${name}, people run from a car doing ${speed} m/s and are never shoved`, () => {
      const [sim, focus] = make();
      sim.set('cars', false);
      for (let i = 0; i < 20 * 60; i++) sim.step(DT, focus);
      const near = [...sim.peds].filter((p) => !p.onRoad)
        .sort((a, b) => Math.hypot(a.x - focus.x, a.z - focus.z) - Math.hypot(b.x - focus.x, b.z - focus.z)).slice(0, 20);
      let fastest = 0;
      let clear = 0;
      let ran = 0;
      for (const ped of near) {
        if (!sim.peds.includes(ped)) continue;
        // A car coming straight for where they are, from far enough to be seen.
        const target = { x: ped.x, z: ped.z };
        let x = target.x - speed * 2.5;
        let ranThis = false;
        for (let i = 0; i < 200 && sim.peds.includes(ped); i++) {
          x += speed * DT;
          const [px, pz] = [ped.x, ped.z];
          const [stride] = [ped.stride];
          sim.step(DT, focus, [{ x, z: target.z, r: 2.2, speed, vehicle: true, hx: 1, hz: 0, halfL: 2, halfW: 1, vx: speed, vz: 0 }]);
          if (!sim.peds.includes(ped)) break; // knocked over
          const moved = Math.hypot(ped.x - px, ped.z - pz) / DT;
          // Turning a corner of the pavement can jink a little; a shove cannot hide.
          if (Math.abs(x - px) < 25) fastest = Math.max(fastest, moved);
          ranThis ||= Math.abs(ped.hz) > 0.9 && ped.walking && ped.stride > stride && moved > 3;
        }
        if (sim.peds.includes(ped)) clear++;
        if (ranThis) ran++;
      }
      console.log(name, speed, { of: near.length, clear, ran, fastest: fastest.toFixed(1) });
      assert.ok(fastest < RUN * 2.2, `moved at ${fastest} m/s`);
      assert.ok(clear > near.length * 0.7, `only ${clear} got clear`);
      assert.ok(ran > near.length * 0.4, `only ${ran} ran`);
    });
  }
}
