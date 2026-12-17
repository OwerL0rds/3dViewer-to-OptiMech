"""Генерация демонстрационных файлов для папки public/samples.

Запуск:  python3 tools/make_samples.py
Требует: pip install ezdxf trimesh manifold3d numpy
"""
import math
import os

import ezdxf
from ezdxf import colors

OUT = os.path.join(os.path.dirname(__file__), "..", "public", "samples")
os.makedirs(OUT, exist_ok=True)


# ---------------------------------------------------------------- DXF: деталь
def make_detail():
    doc = ezdxf.new("R2010", setup=True)
    doc.header["$INSUNITS"] = 4  # миллиметры
    doc.header["$LUNITS"] = 2
    msp = doc.modelspace()

    for name, color, ltype in [
        ("OUTLINE", colors.WHITE, "CONTINUOUS"),
        ("CENTER", colors.RED, "CENTER"),
        ("DIM", colors.GREEN, "CONTINUOUS"),
        ("HATCH", colors.YELLOW, "CONTINUOUS"),
        ("TEXT", colors.CYAN, "CONTINUOUS"),
    ]:
        if ltype != "CONTINUOUS" and ltype not in doc.linetypes:
            doc.linetypes.add(ltype, pattern=[12.0, 6.0, -2.0, 1.0, -2.0])
        doc.layers.add(name, color=color, linetype=ltype)

    # Блок «болт» — демонстрация BLOCK/INSERT
    blk = doc.blocks.new("BOLT_M8")
    blk.add_circle((0, 0), 4.0, dxfattribs={"layer": "OUTLINE"})
    blk.add_circle((0, 0), 6.8, dxfattribs={"layer": "CENTER"})
    blk.add_line((-9, 0), (9, 0), dxfattribs={"layer": "CENTER"})
    blk.add_line((0, -9), (0, 9), dxfattribs={"layer": "CENTER"})

    # Плита 160x100 со скруглёнными углами
    msp.add_lwpolyline(
        [(0, 0), (160, 0), (160, 100), (0, 100)],
        close=True,
        dxfattribs={"layer": "OUTLINE"},
    )
    # Внутренний контур / окно
    msp.add_lwpolyline(
        [(55, 30), (105, 30), (105, 70), (55, 70)],
        close=True,
        dxfattribs={"layer": "OUTLINE"},
    )
    # Штриховка окна
    h = msp.add_hatch(color=colors.YELLOW, dxfattribs={"layer": "HATCH"})
    h.set_pattern_fill("ANSI31", scale=1.2)
    h.paths.add_polyline_path([(55, 30), (105, 30), (105, 70), (55, 70)], is_closed=True)

    # Отверстия (вставки блока)
    for x, y in [(20, 20), (140, 20), (20, 80), (140, 80)]:
        msp.add_blockref("BOLT_M8", (x, y), dxfattribs={"layer": "OUTLINE"})

    # Окружности по центру
    msp.add_circle((80, 50), 14, dxfattribs={"layer": "OUTLINE"})
    msp.add_circle((80, 50), 6, dxfattribs={"layer": "OUTLINE"})

    # Осевые линии
    msp.add_line((80, -10), (80, 110), dxfattribs={"layer": "CENTER"})
    msp.add_line((-10, 50), (170, 50), dxfattribs={"layer": "CENTER"})

    # Размеры
    dim = msp.add_linear_dim(base=(0, 122), p1=(0, 0), p2=(160, 0), dimstyle="EZDXF",
                             override={"dimtxt": 6, "dimasz": 4, "dimexo": 2, "dimlfac": 1},
                             dxfattribs={"layer": "DIM"})
    dim.render()
    dim = msp.add_linear_dim(base=(-30, 0), p1=(0, 0), p2=(0, 100), angle=90,
                             dimstyle="EZDXF", override={"dimtxt": 6, "dimasz": 4, "dimexo": 2, "dimlfac": 1},
                             dxfattribs={"layer": "DIM"})
    dim.render()
    # диаметральный размер рисуем выноской с текстом:
    # dxf-viewer штатно поддерживает только линейные размеры
    msp.add_line((80, 50), (108, 84), dxfattribs={"layer": "DIM"})
    msp.add_line((108, 84), (124, 84), dxfattribs={"layer": "DIM"})
    msp.add_text("⌀28", height=3.5,
                 dxfattribs={"layer": "DIM"}).set_placement((124.5, 82.5))

    # Текст и рамка листа
    msp.add_text("ПЛИТА ОПОРНАЯ  160x100", height=8,
                 dxfattribs={"layer": "TEXT"}).set_placement((0, 141))
    msp.add_text("МАТЕРИАЛ: СТАЛЬ 09Г2С ГОСТ 19281-2014", height=4,
                 dxfattribs={"layer": "TEXT"}).set_placement((0, -24))
    msp.add_text("МАСШТАБ 1:1", height=4,
                 dxfattribs={"layer": "TEXT"}).set_placement((132, -24))

    path = os.path.join(OUT, "detail-plate.dxf")
    doc.saveas(path)
    print("DXF  ", path, os.path.getsize(path), "bytes")


# ------------------------------------------------------------- DXF: план/схема
def make_plan():
    doc = ezdxf.new("R2010", setup=True)
    doc.header["$INSUNITS"] = 6  # метры
    msp = doc.modelspace()
    doc.layers.add("WALLS", color=colors.WHITE)
    doc.layers.add("WINDOWS", color=colors.CYAN)
    doc.layers.add("FURNITURE", color=colors.GRAY)
    doc.layers.add("DIM", color=colors.GREEN)
    doc.layers.add("TEXT", color=colors.YELLOW)

    def wall_rect(x, y, w, h, thick=0.3):
        msp.add_lwpolyline([(x, y), (x + w, y), (x + w, y + h), (x, y + h)],
                           close=True, dxfattribs={"layer": "WALLS"})
        msp.add_lwpolyline(
            [(x + thick, y + thick), (x + w - thick, y + thick),
             (x + w - thick, y + h - thick), (x + thick, y + h - thick)],
            close=True, dxfattribs={"layer": "WALLS"})

    # Наружные и внутренние стены
    wall_rect(0, 0, 12, 8)
    msp.add_line((0, 5), (12, 5), dxfattribs={"layer": "WALLS"})
    msp.add_line((7, 0), (7, 5), dxfattribs={"layer": "WALLS"})

    # Окна
    for x1, x2 in [(2, 4.5), (8.5, 11)]:
        msp.add_line((x1, 8), (x2, 8), dxfattribs={"layer": "WINDOWS"})
        msp.add_line((x1, 7.85), (x2, 7.85), dxfattribs={"layer": "WINDOWS"})
    # Двери (дуги)
    msp.add_arc((7, 2.2), 0.9, 0, 90, dxfattribs={"layer": "WINDOWS"})
    msp.add_arc((3.2, 5), 0.9, 180, 270, dxfattribs={"layer": "WINDOWS"})

    # Мебель
    msp.add_lwpolyline([(0.4, 0.4), (3.4, 0.4), (3.4, 2.2), (0.4, 2.2)],
                       close=True, dxfattribs={"layer": "FURNITURE"})
    msp.add_circle((9.5, 2.5), 0.6, dxfattribs={"layer": "FURNITURE"})
    msp.add_lwpolyline([(7.6, 6.0), (11.2, 6.0), (11.2, 6.8), (7.6, 6.8)],
                       close=True, dxfattribs={"layer": "FURNITURE"})

    # Размеры и подписи
    dim = msp.add_linear_dim(base=(0, -1.5), p1=(0, 0), p2=(12, 0), dimstyle="EZDXF",
                             override={"dimlfac": 1, "dimtxt": 0.4, "dimasz": 0.25},
                             dxfattribs={"layer": "DIM"})
    dim.render()
    for x, y, label in [(1.5, 3.0, "СПАЛЬНЯ"), (9.0, 3.2, "КУХНЯ-СТОЛОВАЯ"),
                        (9.3, 6.6, "ШКАФ")]:
        msp.add_text(label, height=0.35,
                     dxfattribs={"layer": "TEXT"}).set_placement((x, y))
    msp.add_text("ПЛАН 1-ГО ЭТАЖА, М 1:100", height=0.5,
                 dxfattribs={"layer": "TEXT"}).set_placement((0, 9.2))

    path = os.path.join(OUT, "plan.dxf")
    doc.saveas(path)
    print("DXF  ", path, os.path.getsize(path), "bytes")


# ------------------------------------------------------------ 3D: кронштейн
def make_3d():
    import trimesh

    base = trimesh.creation.box(extents=(60, 40, 8))
    base.apply_translation((0, 0, 4))

    web = trimesh.creation.box(extents=(30, 8, 30))
    web.apply_translation((0, -16, 23))

    cyl = trimesh.creation.cylinder(radius=12, height=8, sections=64)
    cyl.apply_translation((0, 0, 4))

    part = trimesh.boolean.difference([base, cyl], engine="manifold")
    part = trimesh.boolean.union([part, web], engine="manifold")

    for x, y in [(-22, -12), (22, -12), (-22, 12), (22, 12)]:
        hole = trimesh.creation.cylinder(radius=4, height=12, sections=48)
        hole.apply_translation((x, y, 4))
        part = trimesh.boolean.difference([part, hole], engine="manifold")

    part = part.copy()
    part.apply_transform(trimesh.transformations.rotation_matrix(-math.pi / 2, (1, 0, 0)))
    part.apply_translation(-part.centroid)

    for ext, name in [(".stl", "bracket.stl"), (".obj", "bracket.obj"), (".glb", "bracket.glb")]:
        path = os.path.join(OUT, name)
        part.export(path)
        print("3D   ", path, os.path.getsize(path), "bytes")
    print("     граней:", len(part.faces), " вершин:", len(part.vertices))


if __name__ == "__main__":
    make_detail()
    make_plan()
    make_3d()
