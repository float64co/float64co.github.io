# Tour De Force

three.js + Rapier (WASM physics), served by Flask on Tornado.

## Setup
    python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
    cd client && npm install && npm run build && cd ..

## Run
    .venv/bin/python server.py        # http://127.0.0.1:8000

## Putting it on a static site (GitHub Pages)
Run `npm run build` in `client/`, then copy the project into the site as a folder,
without `.venv` or `node_modules`:

    rsync -a --delete --exclude .venv --exclude node_modules --exclude client/public/music --exclude client/old \
      ~/src/js/game/ <your-site-repo>/game/

It is then at `https://<your-site>/game/`. Only publish music you have the right to.

While editing, run `npm run watch` in `client/` and refresh the page.
Tests: `npm test` in `client/`.

Performance: `npm run bench` times the CPU side without a browser. In game, `var_perf=1` shows the info box (top left), the frame rate and where each frame goes, `var_perf=2` adds a chart of the last 5 seconds, and `var_resolution=0.5` draws at half sharpness (if that raises the frame rate, the graphics card is the limit).

The game opens with a short intro; click or press a key to skip it.

Click to play. Esc releases the mouse and pauses the game. The music is off to begin with: the slider beside the pause menu's text, `var_volume` or M turns it on for vehicles.

Press ` in game for the console (`help` lists commands). Settings are variables: `var_peds=0`, `var_vehicle=bicycle`, `var_engine=5000`. Type any part of a name (`var_`, `radius`, `ped`) and press Tab to list matches.

The city is dressed as London (`client/src/streetscape.js`, `client/src/london.js`): brick and stone, slate roofs, double yellow lines, red phone and post boxes, black cabs, red double-deckers (too heavy to knock about, but they dent, burn and stop; F beside one takes it, G flies it) and a clock tower at `tp 90 -60`.

### Weapons
Scroll on foot: bare hands, Glock 17, BRN-180, shotgun, rocket launcher and C4. Rockets and C4 go off with a blast that hurts people (you too, unless suited), throws and wrecks cars and blows over street lights; walls shelter from it, and buildings are not damaged. Click to throw C4, which sticks to what it hits, up to eight at once; right click, with C4 out, sets it all off.

### Breakable buildings
`var_destructible=1` makes the buildings within `var_destructible_radius` metres of you (200 by default) breakable, as in the `destructible` demo: they become hollow shells of blocks, which bullets chip away, rockets and C4 blow holes in, and which come down in pieces when what holds them up is gone. Buildings you have not touched are swapped back when you move off. You can see the change at the edge of the radius, as the blocks are squarer than the real buildings. People and traffic still steer round the old outlines, and vehicles do not damage the walls. It is a crime: breaking a block with a shot, a blast that breaks or brings down any of a building, and more still for bringing down a lot of it. People hurt or killed by what you have brought down count against you too.

### Police
One officer in five is a robot (white and blue, one eye, bars across the chest). At five stars some police cars are unmarked: plain black, with blue lights in the grille and windows.

### The gang
Crews of eight to twelve, dressed all in black, turn up on the pavement 45 to 60 m ahead of you (the first after 8 seconds, then 10 seconds after one is dealt with or left more than 120 m behind). If one spots you or your squad within 40 m they all open fire. If you drive off, or get more than 35 m away, they take cars off the road (not yours or the police's), up to four to a car, and give chase, leaning out of the windows to shoot. They get out when you stop near them, and they keep after you for up to 180 m. If you take to the air their cars follow, and come down when you do. If you are on a green, they and the police drive across the grass to you. Their shooting earns them a wanted level of their own (shown in the info box, with `var_perf=1`), and police are sent after them as well as, or instead of, you: up to `var_police_cars` (10 by default) of them, which is all of them at five stars, shared out if you are wanted too. Shooting them yourself is still a crime. `var_gang=0` turns them off. `var_police_immunity=1`, which is how the game begins, makes the police ignore you and your squad and go only for the gang (your stars still build up and fade behind the scenes, but are not shown). `var_police_immunity=0` has them come for you too.

### Lighting
A moving sun with warm mornings and evenings under a graded sky, film-like tone mapping, soft shadows under cars and people and at the foot of walls, and a glow around lamps, headlights, sirens and sparks. Each can be switched off from the console: `var_tonemap=0`, `var_sky=0`, `var_shading=0`, `var_glow=0`. Hold C to look behind you, in a vehicle or on foot (no firing while you do). In a vehicle the mouse swings the view round it (click to capture the pointer); C puts it back behind.

F also bails out of a car or bus in mid-air, or of a helicopter or spaceplane whenever it is moving. The vapour suit takes no harm from falls (you land on your feet) or from being hit by vehicles. Landing from more than about 2.5 m hurts, from about 6 m knocks you down, and from about 18 m kills. Jump out faster than 18 mph (without the suit) and you tumble as a ragdoll, getting up once you have come to rest if you have any health left.

### Real London
The game is played in central London, from OpenStreetMap. Add `?map=square` to the address for the older made-up city on a square grid instead. London is the same game as the square city (police and wanted level, guns and punching, HP, carjacking, your squad, vapour suits, flying cars and flying traffic, breakable lights and lamps), played on the real streets:

- Cars and red buses follow the real roads, one-way where they are, keeping left, and stop at lights where London has them. People walk the pavements and jump out of the way of fast cars.
- You wake at St Thomas', Guy's or Bart's, or are taken to Charing Cross, West End Central or Bishopsgate police station.
- Landmarks: the Elizabeth Tower, Nelson's Column, St Paul's, Buckingham Palace (`tp -2286 583` puts you on the Mall in front of it), the London Eye, Tower Bridge, the Shard and the Gherkin, plus phone and pillar boxes. They are simple shapes, placed by their real positions. None of them can be broken, even with `var_destructible=1`.
- Crashed traffic stays where it is; it does not find its way back on to the road as it does in the square city.

The map is `client/public/london/map.json`, made by `tools/build_london.py`; its data is (c) OpenStreetMap contributors (ODbL), so keep that credit.

## Traffic simulation (C++ / WebAssembly)

Source: `client/native/traffic.cpp`. The compiled module is checked into
`client/src/wasm/`, so you only need a compiler if you edit the C++:

    .venv/bin/pip install -r requirements-build.txt
    cd client && npm run wasm && npm run build

`client/old/traffic-sim.reference.js` is the previous JavaScript version, kept
for reference. Nothing imports it.
