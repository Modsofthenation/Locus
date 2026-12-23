/** Executed only by the local Blender binary with --factory-startup --disable-autoexec. */
export const BLENDER_BRIDGE_SCRIPT = String.raw`import bpy
import json
import math
import os
import runpy
import sys
import traceback
import zipfile
from mathutils import Vector

args = sys.argv[sys.argv.index("--") + 1:]
with open(args[0], "r", encoding="utf-8") as fh:
    req = json.load(fh)
out = req["output"]
file = req["file"]
action = req["action"]
report = {}

MAX_RENDER = 1600
MAX_TOPOLOGY_POLYS = 300000
GEOMETRY = {"MESH", "CURVE", "SURFACE", "FONT", "META"}


def rounded(values, digits=4):
    return [round(float(v), digits) for v in values]


def renderable(scene):
    return [o for o in scene.objects if o.type in GEOMETRY and not o.hide_render]


def scene_bounds(objects):
    points = [o.matrix_world @ Vector(c) for o in objects for c in o.bound_box]
    if not points:
        return None
    low = Vector([min(p[i] for p in points) for i in range(3)])
    high = Vector([max(p[i] for p in points) for i in range(3)])
    return low, high


def topology(mesh):
    """Open and non-manifold edges after welding, so split normals do not count as holes."""
    if len(mesh.polygons) > MAX_TOPOLOGY_POLYS:
        return None
    import bmesh
    bm = bmesh.new()
    try:
        bm.from_mesh(mesh)
        bmesh.ops.remove_doubles(bm, verts=bm.verts[:], dist=1e-6)
        return {
            "openEdges": sum(1 for e in bm.edges if len(e.link_faces) == 1),
            "nonManifoldEdges": sum(1 for e in bm.edges if len(e.link_faces) > 2),
            "looseVertices": sum(1 for v in bm.verts if not v.link_edges),
        }
    finally:
        bm.free()


def describe(obj):
    entry = {
        "name": obj.name,
        "type": obj.type,
        "location": rounded(obj.location),
        "rotation": rounded([math.degrees(a) for a in obj.matrix_basis.to_euler()], 2),
        "scale": rounded(obj.scale),
    }
    if obj.parent:
        entry["parent"] = obj.parent.name
    if obj.hide_render:
        entry["hiddenInRender"] = True
    if obj.type in GEOMETRY:
        entry["dimensions"] = rounded(obj.dimensions)
        entry["materials"] = [s.material.name if s.material else None for s in obj.material_slots]
    if obj.modifiers:
        entry["modifiers"] = [{"name": m.name, "type": m.type} for m in obj.modifiers]
    if obj.type == "MESH":
        mesh = obj.data
        entry["vertices"] = len(mesh.vertices)
        entry["polygons"] = len(mesh.polygons)
        entry["triangles"] = sum(max(0, len(p.vertices) - 2) for p in mesh.polygons)
        entry["uvLayers"] = [layer.name for layer in mesh.uv_layers]
        shape = topology(mesh)
        if shape:
            entry.update(shape)
    elif obj.type == "ARMATURE":
        entry["bones"] = [b.name for b in obj.data.bones][:200]
    return entry


def uses_image(material):
    tree = material.node_tree if material else None
    return bool(tree and any(n.type == "TEX_IMAGE" and n.image for n in tree.nodes))


def warnings_for(objects):
    notes = []
    for obj in objects:
        if obj.type != "MESH":
            continue
        name = obj.name
        if not obj.data.polygons:
            notes.append(name + ": mesh has no faces")
            continue
        if any(abs(s - 1.0) > 1e-4 for s in obj.scale):
            notes.append(name + ": scale is not applied")
        if any(s < 0 for s in obj.scale):
            notes.append(name + ": negative scale flips normals on export")
        slots = [s.material for s in obj.material_slots]
        if not any(slots):
            notes.append(name + ": no material")
        elif any(uses_image(m) for m in slots) and not obj.data.uv_layers:
            notes.append(name + ": textured material but no UV map")
        shape = topology(obj.data)
        if shape and shape["nonManifoldEdges"]:
            notes.append(name + ": %d non-manifold edges" % shape["nonManifoldEdges"])
        if shape and shape["openEdges"]:
            notes.append(name + ": %d open edges (not watertight)" % shape["openEdges"])
    return notes


def inspect_scene():
    scene = bpy.context.scene
    objects = list(bpy.data.objects)
    bounds = scene_bounds(renderable(scene))
    return {
        "file": bpy.data.filepath,
        "scenes": [s.name for s in bpy.data.scenes],
        "activeScene": scene.name,
        "units": {
            "system": scene.unit_settings.system,
            "scaleLength": round(scene.unit_settings.scale_length, 6),
        },
        "engine": scene.render.engine,
        "camera": scene.camera.name if scene.camera else None,
        "lights": [o.name for o in scene.objects if o.type == "LIGHT"],
        "dimensions": rounded(bounds[1] - bounds[0]) if bounds else None,
        "triangles": sum(
            sum(max(0, len(p.vertices) - 2) for p in o.data.polygons)
            for o in objects if o.type == "MESH"
        ),
        "objects": [describe(o) for o in objects[:2000]],
        "objectCount": len(objects),
        "materials": [
            {"name": m.name, "users": m.users, "textured": uses_image(m)}
            for m in bpy.data.materials
        ][:500],
        "actions": [
            {"name": a.name, "frames": rounded(a.frame_range, 1)} for a in bpy.data.actions
        ][:200],
        "missingImages": [
            img.filepath for img in bpy.data.images
            if img.source == "FILE" and not img.packed_file
            and not os.path.exists(bpy.path.abspath(img.filepath))
        ],
    }


def frame_camera(scene, notes):
    """Temporary camera. Only the render sees it: the .blend is never saved afterwards."""
    bounds = scene_bounds(renderable(scene))
    low, high = bounds if bounds else (Vector((-1, -1, -1)), Vector((1, 1, 1)))
    center = (low + high) / 2
    radius = max((high - low).length / 2, 0.001)
    data = bpy.data.cameras.new("Locus preview camera")
    camera = bpy.data.objects.new("Locus preview camera", data)
    scene.collection.objects.link(camera)
    scene.camera = camera
    width = scene.render.resolution_x * scene.render.pixel_aspect_x
    height = scene.render.resolution_y * scene.render.pixel_aspect_y
    half = data.angle / 2
    if width != height:
        half = math.atan(math.tan(half) * min(width, height) / max(width, height))
    distance = radius / math.sin(half) * 1.05
    direction = Vector((1.0, -1.35, 0.8)).normalized()
    camera.location = center + direction * distance
    camera.rotation_euler = (center - camera.location).to_track_quat("-Z", "Y").to_euler()
    data.clip_start = max(distance / 1000, 1e-5)
    data.clip_end = max(distance + radius * 4, 100.0)
    notes.append("The scene has no camera, so the preview used a temporary one framing every object.")


def light_scene(scene, notes):
    world = scene.world
    if any(o.type == "LIGHT" and not o.hide_render for o in scene.objects):
        return
    if world and world.node_tree and any(
        n.type in {"TEX_ENVIRONMENT", "TEX_SKY"} for n in world.node_tree.nodes
    ):
        return
    for name, energy, rotation in (("key", 3.0, (0.75, 0.1, 0.6)), ("fill", 1.2, (1.0, 0.0, -1.2))):
        data = bpy.data.lights.new("Locus preview " + name, "SUN")
        data.energy = energy
        light = bpy.data.objects.new(data.name, data)
        light.rotation_euler = rotation
        scene.collection.objects.link(light)
    notes.append("The scene has no lights, so the preview used temporary ones.")


def render_preview():
    scene = bpy.context.scene
    bpy.context.view_layer.update()
    notes = []
    if not renderable(scene):
        notes.append("Nothing in this scene is visible to the renderer.")
    if not scene.camera:
        frame_camera(scene, notes)
    light_scene(scene, notes)
    settings = scene.render
    settings.filepath = os.path.join(out, "preview.png")
    if hasattr(settings.image_settings, "media_type"):
        settings.image_settings.media_type = "IMAGE"
    settings.image_settings.file_format = "PNG"
    # Scale both axes together. Clamping each axis on its own squashed wide renders.
    percent = min(settings.resolution_percentage, 100)
    longest = max(settings.resolution_x, settings.resolution_y)
    settings.resolution_percentage = max(1, min(percent, int(MAX_RENDER * 100 / longest)))
    headless = sys.platform.startswith("linux") and not (
        os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY")
    )
    if headless and settings.engine != "CYCLES":
        try:
            settings.engine = "CYCLES"
            scene.cycles.samples = 32
            notes.append("No display is available, so the preview used Cycles instead of EEVEE.")
        except TypeError:
            pass
    bpy.ops.render.render(write_still=True)
    result = {
        "image": "preview.png",
        "scene": scene.name,
        "width": int(settings.resolution_x * settings.resolution_percentage / 100),
        "height": int(settings.resolution_y * settings.resolution_percentage / 100),
    }
    if notes:
        result["notes"] = notes
    return result


def export_scene(fmt):
    path = os.path.join(out, "asset." + fmt)
    if fmt == "glb":
        # Applying modifiers would drop shape keys, so keep those scenes as they are.
        shaped = any(getattr(o.data, "shape_keys", None) for o in bpy.data.objects if o.type == "MESH")
        bpy.ops.export_scene.gltf(filepath=path, export_format="GLB", export_apply=not shaped)
    elif fmt == "fbx":
        bpy.ops.export_scene.fbx(filepath=path)
    elif fmt == "obj":
        # OBJ keeps materials and textures in separate files, so ship them together.
        folder = os.path.join(out, "obj")
        os.mkdir(folder)
        bpy.ops.wm.obj_export(filepath=os.path.join(folder, "asset.obj"), path_mode="COPY")
        path = os.path.join(out, "asset.zip")
        with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as bundle:
            for base, _dirs, names in os.walk(folder):
                for name in sorted(names):
                    full = os.path.join(base, name)
                    bundle.write(full, os.path.relpath(full, folder))
    elif fmt == "stl":
        bpy.ops.wm.stl_export(filepath=path)
    else:
        raise RuntimeError("Unsupported export format")
    result = {"export": os.path.basename(path), "format": fmt, "bytes": os.stat(path).st_size}
    if fmt == "obj":
        with zipfile.ZipFile(path) as bundle:
            result["files"] = bundle.namelist()[:200]
    return result


def run_script(path):
    try:
        runpy.run_path(path, run_name="__main__")
    except SystemExit as exc:
        # sys.exit() and sys.exit(0) are a normal way to finish a script.
        if exc.code not in (None, 0):
            raise RuntimeError("Script exited with " + str(exc.code))


try:
    if action == "create":
        bpy.ops.wm.read_factory_settings(use_empty=True)
        bpy.ops.mesh.primitive_cube_add()
        bpy.ops.object.camera_add(location=(6.0, -6.0, 4.5))
        camera = bpy.context.object
        direction = Vector((0.0, 0.0, 0.0)) - camera.location
        camera.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
        bpy.context.scene.camera = camera
        bpy.ops.object.light_add(type="AREA", location=(3.0, -4.0, 6.0))
        bpy.context.object.data.energy = 800
        bpy.context.object.data.shape = "DISK"
        bpy.context.object.data.size = 5
        bpy.ops.wm.save_as_mainfile(filepath=file)
        report["file"] = file
    elif action == "inspect" or action == "validate":
        report = inspect_scene()
        if action == "validate":
            report["warnings"] = warnings_for(list(bpy.data.objects))[:200]
            if report["missingImages"]:
                raise RuntimeError(
                    "Missing external images: " + ", ".join(report["missingImages"][:10])
                )
    elif action == "render":
        report = render_preview()
    elif action == "export":
        report = export_scene(req["format"])
    elif action == "script":
        # Approved by the local operator, and runs with that user's permissions.
        run_script(req["script"])
        bpy.ops.wm.save_as_mainfile(filepath=file)
        report = {"script": os.path.basename(req["script"]), "file": file}
        if req.get("preview"):
            # The change is already saved, so a failed preview must not fail the edit.
            try:
                report["preview"] = render_preview()
            except Exception as exc:
                report["previewError"] = str(exc)
    else:
        raise RuntimeError("Unsupported Blender action")
except Exception as exc:
    report["error"] = str(exc)
    report["trace"] = traceback.format_exc()[-6000:]
    print(report["trace"], file=sys.stderr)
    with open(os.path.join(out, "report.json"), "w", encoding="utf-8") as fh:
        json.dump(report, fh)
    sys.exit(1)
with open(os.path.join(out, "report.json"), "w", encoding="utf-8") as fh:
    json.dump(report, fh)
`;
