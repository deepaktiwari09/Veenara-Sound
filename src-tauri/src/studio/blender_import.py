"""Run from Blender's Text Editor, or with blender --python Blender.py."""
import json
from pathlib import Path
import bpy


def import_stems(folder):
    data = json.loads((folder / "project.json").read_text(encoding="utf8"))
    scene = bpy.context.scene
    editor = scene.sequence_editor_create()
    strips = editor.strips if hasattr(editor, "strips") else editor.sequences
    base = max((s.channel for s in strips), default=0)
    if base + len(data["stems"]) > 128:
        raise ValueError("Not enough free sequencer channels.")
    files = [folder / row["file"] for row in data["stems"]]
    if not all(f.resolve().parent == folder and f.suffix == ".wav" and f.is_file() for f in files):
        raise ValueError("Keep the WAV stems beside project.json.")
    start = scene.frame_start
    for i, (row, path) in enumerate(zip(data["stems"], files), 1):
        strip = strips.new_sound(row["name"], str(path), base + i, start)
        strip.mute = not row["enabled"]
        scene.frame_end = max(scene.frame_end, strip.frame_final_end - 1)
    fps = scene.render.fps / scene.render.fps_base
    for marker in data["timeline"]["markers"]:
        scene.timeline_markers.new(marker["name"], frame=start + round(marker["at"] * fps / 1000))


import_stems(Path(bpy.path.abspath(__file__)).resolve().parent)
