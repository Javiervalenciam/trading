"""Regenera colab/jev_trader_colab.ipynb a partir de colab/arranque_colab.py.

Uso:  python -I scripts/generar_notebook_colab.py
Las celdas se separan con líneas `# %%` (código) y `# %% [markdown]` (texto).
"""

import json
import re
from pathlib import Path

RAIZ = Path(__file__).resolve().parent.parent
fuente = (RAIZ / "colab" / "arranque_colab.py").read_text(encoding="utf-8")

celdas = []
for bloque in re.split(r"^# %%", fuente, flags=re.M):
    if not bloque.strip():
        continue
    md = bloque.startswith(" [markdown]")
    cuerpo = bloque[len(" [markdown]"):] if md else bloque
    lineas = cuerpo.strip("\n").split("\n")
    if md:
        lineas = [l[2:] if l.startswith("# ") else l.lstrip("#") for l in lineas]
    celda = {
        "cell_type": "markdown" if md else "code",
        "metadata": {},
        "source": [l + "\n" for l in lineas[:-1]] + [lineas[-1]],
    }
    if not md:
        celda.update({"execution_count": None, "outputs": []})
    celdas.append(celda)

cuaderno = {
    "cells": celdas,
    "metadata": {"colab": {"provenance": []}, "kernelspec": {"name": "python3", "display_name": "Python 3"}},
    "nbformat": 4,
    "nbformat_minor": 5,
}
destino = RAIZ / "colab" / "jev_trader_colab.ipynb"
destino.write_text(json.dumps(cuaderno, indent=1, ensure_ascii=False), encoding="utf-8")
print(f"{len(celdas)} celdas -> {destino}")
