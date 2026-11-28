"""Turn OpenStreetMap data (Overpass JSON) into the game's compact London map.

Usage: python3 -I tools/build_london.py <folder with roads.json and buildings*.json>
Writes client/public/london/map.json. Map data (c) OpenStreetMap contributors,
available under the Open Database Licence (ODbL).
"""
import glob
import json
import math
import sys
from pathlib import Path

SOUTH, WEST, NORTH, EAST = 51.4930, -0.1460, 51.5210, -0.0700
LAT0, LON0 = (SOUTH + NORTH) / 2, (WEST + EAST) / 2
M_PER_LON = 111320 * math.cos(math.radians(LAT0))
M_PER_LAT = 111250
HALF_X = (EAST - WEST) / 2 * M_PER_LON
HALF_Z = (NORTH - SOUTH) / 2 * M_PER_LAT
# Road widths in metres, kerb to kerb.
WIDTHS = {"motorway": 15, "trunk": 14, "primary": 13, "secondary": 11, "tertiary": 10,
          "unclassified": 8, "residential": 8, "living_street": 6, "pedestrian": 6}


def project(point):
    """East is +x and north is -z."""
    return ((point["lon"] - LON0) * M_PER_LON, -(point["lat"] - LAT0) * M_PER_LAT)


def simplify(points, tolerance):
    """Douglas-Peucker."""
    if len(points) < 3:
        return points
    (ax, az), (bx, bz) = points[0], points[-1]
    length = math.hypot(bx - ax, bz - az)
    best, index = 0, 0
    for i in range(1, len(points) - 1):
        px, pz = points[i]
        if length < 1e-9:
            d = math.hypot(px - ax, pz - az)
        else:
            d = abs((bx - ax) * (az - pz) - (ax - px) * (bz - az)) / length
        if d > best:
            best, index = d, i
    if best <= tolerance:
        return [points[0], points[-1]]
    return simplify(points[: index + 1], tolerance)[:-1] + simplify(points[index:], tolerance)


def clip_ring(ring):
    """Sutherland-Hodgman against the edges of the map."""
    for axis, limit, sign in ((0, HALF_X, 1), (0, HALF_X, -1), (1, HALF_Z, 1), (1, HALF_Z, -1)):
        out = []
        for i, p in enumerate(ring):
            q = ring[i - 1]
            inside_p, inside_q = sign * p[axis] <= limit, sign * q[axis] <= limit
            if inside_p != inside_q:
                t = (sign * limit - q[axis]) / (p[axis] - q[axis])
                out.append((q[0] + (p[0] - q[0]) * t, q[1] + (p[1] - q[1]) * t))
            if inside_p:
                out.append(p)
        ring = out
        if not ring:
            break
    return ring


def area(ring):
    return abs(sum(ring[i - 1][0] * p[1] - p[0] * ring[i - 1][1] for i, p in enumerate(ring))) / 2


def closed_ring(points, tolerance):
    if len(points) > 1 and points[0] == points[-1]:
        points = points[:-1]
    if len(points) < 3:
        return []
    middle = len(points) // 2
    ring = simplify(points[: middle + 1], tolerance)[:-1] + simplify(points[middle:] + points[:1], tolerance)[:-1]
    return ring if len(ring) >= 3 else []


def stitch(ways):
    """Join a relation's member ways end to end into rings."""
    ways = [list(w) for w in ways if len(w) > 1]
    rings = []
    while ways:
        ring = ways.pop()
        while ring[0] != ring[-1]:
            for i, way in enumerate(ways):
                if way[0] == ring[-1]:
                    ring += ways.pop(i)[1:]
                elif way[-1] == ring[-1]:
                    ring += ways.pop(i)[::-1][1:]
                else:
                    continue
                break
            else:
                break  # open at the edge of the data: close it straight across
        rings.append(ring)
    return rings


def flat(points):
    """Decimetres, as a flat list of integers."""
    return [round(v * 10) for p in points for v in p]


def areas_of(elements, wanted):
    """Polygons, each [outer, hole, hole...], for ways and relations that are wanted."""
    found = []
    for e in elements:
        if not wanted(e.get("tags", {})):
            continue
        if e["type"] == "way":
            outers, inners = [[project(p) for p in e["geometry"]]], []
        elif e["type"] == "relation":
            ways = {"outer": [], "inner": []}
            for m in e["members"]:
                if m.get("geometry"):
                    ways.get(m.get("role") or "outer", ways["outer"]).append([project(p) for p in m["geometry"]])
            outers, inners = stitch(ways["outer"]), stitch(ways["inner"])
        else:
            continue
        for outer in outers:
            ring = closed_ring(clip_ring(outer), 1.5)
            if not ring or area(ring) < 200:
                continue
            holes = [closed_ring(clip_ring(h), 1.5) for h in inners]
            found.append([flat(ring)] + [flat(h) for h in holes if h])
    return found


SPEEDS = {"motorway": 14, "trunk": 13, "primary": 12, "secondary": 11, "tertiary": 10}  # m/s


def largest_component(node_count, links):
    """The biggest set of nodes that can all reach one another (Tarjan, without recursion)."""
    order, low, stack, on_stack, best = {}, {}, [], set(), set()
    for root in range(node_count):
        if root in order:
            continue
        work = [(root, iter(links[root]))]
        order[root] = low[root] = len(order)
        stack.append(root)
        on_stack.add(root)
        while work:
            node, rest = work[-1]
            for to in rest:
                if to not in order:
                    order[to] = low[to] = len(order)
                    stack.append(to)
                    on_stack.add(to)
                    work.append((to, iter(links[to])))
                    break
                if to in on_stack:
                    low[node] = min(low[node], order[to])
            else:
                work.pop()
                if work:
                    low[work[-1][0]] = min(low[work[-1][0]], low[node])
                if low[node] == order[node]:
                    group = set()
                    while True:
                        top = stack.pop()
                        on_stack.discard(top)
                        group.add(top)
                        if top == node:
                            break
                    if len(group) > len(best):
                        best = group
    return best


def road_graph(elements):
    """The network vehicles drive on: junctions, and the stretches between them.

    Each edge is [from, to, width, flags, speed, x, z, ...] with the points in
    between in decimetres. flags: 1 one way (from -> to), 2 part of the network
    that traffic can circulate on.
    """
    ways = []
    for e in elements:
        tags = e.get("tags", {})
        kind = tags.get("highway", "").removesuffix("_link")
        if e["type"] != "way" or kind not in WIDTHS or kind == "pedestrian" or tags.get("area") == "yes":
            continue
        if tags.get("tunnel") in ("yes", "building_passage") or int(tags.get("layer", "0").split(";")[0] or 0) < 0:
            continue
        shut = ("no", "private")
        if tags.get("motor_vehicle", tags.get("access")) in shut and tags.get("bus") != "yes":
            continue
        nodes = list(e["nodes"])
        points = [project(p) for p in e["geometry"]]
        oneway = tags.get("oneway")
        if oneway == "-1":
            nodes.reverse()
            points.reverse()
        one = oneway in ("yes", "true", "1", "-1") or (
            tags.get("junction") in ("roundabout", "circular") and oneway != "no")
        inside = [abs(x) <= HALF_X and abs(z) <= HALF_Z for x, z in points]
        ways.append((nodes, points, inside, WIDTHS[kind], one, SPEEDS.get(kind, 9)))

    uses = {}
    for nodes, *_ in ways:
        for n, ident in enumerate(nodes):
            uses[ident] = uses.get(ident, 0) + (2 if n in (0, len(nodes) - 1) else 1)

    index, places, edges = {}, [], []

    def junction(ident, point):
        if ident not in index:
            index[ident] = len(places)
            places.append(point)
        return index[ident]

    for nodes, points, inside, width, one, speed in ways:
        start = 0
        for n in range(1, len(nodes)):
            if not (inside[n] and inside[n - 1]):
                start = n  # leaves the map: begin again beyond
                continue
            if uses[nodes[n]] > 1 or n == len(nodes) - 1 or not inside[min(n + 1, len(nodes) - 1)]:
                run = simplify(points[start: n + 1], 0.4)
                if len(run) > 1 and nodes[start] != nodes[n]:
                    edges.append([junction(nodes[start], points[start]), junction(nodes[n], points[n]),
                                  width, 1 if one else 0, speed, *flat(run[1:-1])])
                start = n

    links = [[] for _ in places]
    for a, b, _, flags, *_ in edges:
        links[a].append(b)
        if not flags & 1:
            links[b].append(a)
    alive = largest_component(len(places), links)
    for edge in edges:
        if edge[0] in alive and edge[1] in alive:
            edge[3] |= 2
    return {"nodes": flat(places), "edges": edges}


def height_of(tags, ident):
    for key, scale, extra in (("height", 1, 0), ("building:levels", 3.2, 1.5)):
        try:
            value = float(str(tags[key]).replace("m", "").split(";")[0])
            return max(3, min(320, value * scale + extra))
        except (KeyError, ValueError):
            pass
    return 9 + (ident * 2654435761 % 997) / 997 * 12  # unrecorded: an ordinary terrace


def main(folder):
    folder = Path(folder)
    elements = json.loads((folder / "roads.json").read_text())["elements"]

    roads = []
    for e in elements:
        tags = e.get("tags", {})
        kind = tags.get("highway", "").removesuffix("_link")
        if e["type"] != "way" or kind not in WIDTHS or tags.get("area") == "yes":
            continue
        if tags.get("tunnel") in ("yes", "building_passage") or int(tags.get("layer", "0").split(";")[0] or 0) < 0:
            continue
        run = []
        for p in [project(p) for p in e["geometry"]] + [None]:
            if p and abs(p[0]) <= HALF_X and abs(p[1]) <= HALF_Z:
                run.append(p)
                continue
            if len(run) > 1:
                road = {"p": flat(simplify(run, 0.4)), "w": WIDTHS[kind], "k": kind}
                if tags.get("bridge") not in (None, "no"):
                    road["b"] = 1
                if tags.get("oneway") == "yes":
                    road["o"] = 1
                roads.append(road)
            run = []

    graph = road_graph(elements)
    water = areas_of(elements, lambda t: t.get("natural") == "water")
    parks = areas_of(elements, lambda t: t.get("leisure") in ("park", "garden"))
    signals = [flat([project(e)]) for e in elements
               if e["type"] == "node" and abs(project(e)[0]) < HALF_X and abs(project(e)[1]) < HALF_Z]

    buildings, seen = [], set()
    for path in sorted(glob.glob(str(folder / "buildings*.json"))):
        text = Path(path).read_text()
        if not text.startswith("{"):
            continue
        for e in json.loads(text)["elements"]:
            if e["type"] != "way" or e["id"] in seen or "geometry" not in e:
                continue
            seen.add(e["id"])
            tags = e.get("tags", {})
            if tags.get("location") == "underground" or tags.get("building") in ("roof", "no"):
                continue
            points = [project(p) for p in e["geometry"]]
            if any(abs(x) > HALF_X or abs(z) > HALF_Z for x, z in points):
                continue
            ring = closed_ring(points, 0.8)
            if not ring or area(ring) < 25:
                continue
            buildings.append({"p": flat(ring), "h": round(height_of(tags, e["id"]), 1)})

    out = Path(__file__).resolve().parent.parent / "client" / "public" / "london" / "map.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps({
        "attribution": "Map data (c) OpenStreetMap contributors, ODbL",
        "half": [round(HALF_X), round(HALF_Z)],
        "origin": [LAT0, LON0],
        "roads": roads, "water": water, "parks": parks, "buildings": buildings, "signals": signals, "graph": graph,
    }, separators=(",", ":")))
    live = sum(1 for e in graph["edges"] if e[3] & 2)
    print(f"graph: {len(graph['nodes']) // 2} junctions, {len(graph['edges'])} stretches, {live} drivable, "
          f"{sum(1 for e in graph['edges'] if e[3] & 1)} one way")
    print(f"{len(roads)} roads, {len(water)} water, {len(parks)} parks, {len(buildings)} buildings, "
          f"{len(signals)} signals; {out.stat().st_size / 1e6:.1f} MB")


if __name__ == "__main__":
    main(sys.argv[1])
