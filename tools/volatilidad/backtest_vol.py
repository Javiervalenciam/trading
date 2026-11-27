#!/usr/bin/env python
"""
Backtest walk-forward: ¿predice TimesFM la volatilidad de mañana mejor que
"igual que hoy" y que un EWMA (el rival serio)?

Uso (desde la raíz del proyecto, con el venv aislado):
    .venv-timesfm\\Scripts\\python.exe -I tools\\volatilidad\\backtest_vol.py --dias 365
    ... --solo-base      # sin modelo ni descarga de pesos (solo baselines)

Seguridad:
  - Solo lee datos PÚBLICOS de data-api.binance.vision. No usa ninguna clave.
  - No lee ni escribe `.env`. No ejecuta nada descargado: los pesos son
    `model.safetensors` (formato sin pickle) de Hugging Face.
  - No opera. Solo escribe resultados en tools/volatilidad/salida/ (ignorado por git).

Qué mide:
  Proxy de volatilidad diaria = Parkinson (rango alto/bajo). Para cada día t de
  los últimos N, se predice vol[t] usando SOLO datos hasta t-1 (sin look-ahead).
  Compara MAE/RMSE de: naive (vol[t-1]), EWMA(0.94) y TimesFM 2.5.
  Después simula reducir el tamaño cuando se predice vol alta:
      mult = clip(vol_objetivo / vol_predicha, 0.1, 1.0)
  y mide el efecto sobre el riesgo de cola (no sobre el beneficio: no hay señal).
"""

from __future__ import annotations

import argparse
import json
import math
import os
import re
import sys
import time
import urllib.request
from pathlib import Path

import numpy as np

HOST_PERMITIDO = "data-api.binance.vision"
MODELO_HF = "google/timesfm-2.5-200m-pytorch"  # Apache-2.0 (los pesos 3.0 son no comerciales)
SALIDA = Path(__file__).resolve().parent / "salida"
CONTEXTO_MAX = 1024


def descargar_velas(simbolo: str, n: int = 1000) -> np.ndarray:
    """Velas diarias [open, high, low, close] ya cerradas. API pública, sin clave."""
    if not re.fullmatch(r"[A-Z0-9]{5,12}", simbolo):
        raise SystemExit(f"Símbolo no válido: {simbolo!r}")
    url = f"https://{HOST_PERMITIDO}/api/v3/klines?symbol={simbolo}&interval=1d&limit={min(n, 1000)}"
    req = urllib.request.Request(url, headers={"User-Agent": "backtest-vol/1.0"})
    with urllib.request.urlopen(req, timeout=30) as r:  # noqa: S310 (https fijo)
        crudo = json.load(r)
    ahora_ms = time.time() * 1000
    filas = [k for k in crudo if k[6] < ahora_ms]  # descarta la vela de hoy (incompleta)
    return np.array([[float(k[1]), float(k[2]), float(k[3]), float(k[4])] for k in filas])


def parkinson(velas: np.ndarray) -> np.ndarray:
    alto, bajo = velas[:, 1], velas[:, 2]
    return np.sqrt(np.log(alto / bajo) ** 2 / (4 * math.log(2)))


def ewma_prevision(vol: np.ndarray, t: int, lam: float = 0.94) -> float:
    """Previsión de vol[t] con datos hasta t-1 (EWMA sobre la varianza)."""
    var = vol[0] ** 2
    for x in vol[1:t]:
        var = lam * var + (1 - lam) * x**2
    return math.sqrt(var)


def previsiones_timesfm(vol: np.ndarray, indices: list[int]) -> np.ndarray:
    os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
    import timesfm  # import tardío: --solo-base no necesita torch

    print(f"Cargando {MODELO_HF} (la primera vez descarga ~800 MB)...", flush=True)
    modelo = timesfm.TimesFM_2p5_200M_torch.from_pretrained(MODELO_HF, torch_compile=False)
    modelo.compile(
        timesfm.ForecastConfig(
            max_context=CONTEXTO_MAX,
            max_horizon=128,
            normalize_inputs=True,
            use_continuous_quantile_head=True,
            force_flip_invariance=True,
            infer_is_positive=True,
            fix_quantile_crossing=True,
            per_core_batch_size=16,
        )
    )
    entradas = [vol[max(0, t - CONTEXTO_MAX) : t].astype(np.float32) for t in indices]
    puntos, _ = modelo.forecast(horizon=1, inputs=entradas)
    return np.asarray(puntos)[:, 0]


def metricas(real: np.ndarray, pred: np.ndarray) -> dict[str, float]:
    err = pred - real
    return {"mae": float(np.mean(np.abs(err))), "rmse": float(math.sqrt(np.mean(err**2)))}


def simular_tamano(ret: np.ndarray, pred: np.ndarray, vol_obj: np.ndarray) -> dict[str, float]:
    mult = np.clip(vol_obj / np.maximum(pred, 1e-9), 0.1, 1.0)
    r = mult * ret
    curva = np.cumsum(r)
    caida = float(np.max(np.maximum.accumulate(curva) - curva))
    return {
        "exposicion_media": float(np.mean(mult)),
        "desv_diaria": float(np.std(r)),
        "peor_dia": float(np.min(r)),
        "max_caida_log": caida,
        "retorno_log_total": float(curva[-1]),
    }


def main() -> None:
    # La consola de Windows usa cp1252 por defecto; con `-I` PYTHONIOENCODING se ignora.
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--simbolo", default="BTCUSDT")
    ap.add_argument("--dias", type=int, default=365, help="días de evaluación walk-forward")
    ap.add_argument("--solo-base", action="store_true", help="solo baselines, sin TimesFM")
    a = ap.parse_args()

    velas = descargar_velas(a.simbolo)
    vol = parkinson(velas)
    cierre = velas[:, 3]
    ret = np.diff(np.log(cierre), prepend=np.log(cierre[0]))
    n = len(vol)
    dias = min(a.dias, n - 200)
    indices = list(range(n - dias, n))
    print(f"{a.simbolo}: {n} velas cerradas, evaluando {dias} días (hasta {time.strftime('%Y-%m-%d')}).")

    real = vol[indices]
    pred: dict[str, np.ndarray] = {
        "naive (igual que hoy)": np.array([vol[t - 1] for t in indices]),
        "EWMA 0.94": np.array([ewma_prevision(vol, t) for t in indices]),
    }
    if not a.solo_base:
        pred["TimesFM 2.5"] = previsiones_timesfm(vol, indices)

    base = metricas(real, pred["naive (igual que hoy)"])
    ewma = metricas(real, pred["EWMA 0.94"])
    objetivo = np.array([np.median(vol[max(0, t - 365) : t]) for t in indices])  # vol "normal" sin look-ahead
    ret_eval = ret[indices]

    print(f"\n{'modelo':26} {'MAE':>9} {'RMSE':>9} {'MAE vs naive':>13} {'MAE vs EWMA':>12}")
    informe: dict = {"simbolo": a.simbolo, "dias": dias, "modelos": {}}
    for nombre, p in pred.items():
        m = metricas(real, p)
        mejora_n = 100 * (1 - m["mae"] / base["mae"])
        mejora_e = 100 * (1 - m["mae"] / ewma["mae"])
        print(f"{nombre:26} {m['mae']:9.5f} {m['rmse']:9.5f} {mejora_n:+12.1f}% {mejora_e:+11.1f}%")
        informe["modelos"][nombre] = {**m, "mejora_mae_vs_naive_pct": mejora_n, "mejora_mae_vs_ewma_pct": mejora_e}

    print(f"\nReducir tamaño cuando la vol prevista es alta (mult = clip(vol_obj/vol_prev, 0.1, 1)):")
    print(f"{'modelo':26} {'expos.':>7} {'desv.diaria':>12} {'peor día':>9} {'máx.caída':>10}")
    sin = {
        "exposicion_media": 1.0,
        "desv_diaria": float(np.std(ret_eval)),
        "peor_dia": float(np.min(ret_eval)),
        "max_caida_log": float(np.max(np.maximum.accumulate(np.cumsum(ret_eval)) - np.cumsum(ret_eval))),
        "retorno_log_total": float(np.sum(ret_eval)),
    }
    print(f"{'sin ajuste (tamaño fijo)':26} {sin['exposicion_media']:7.2f} {sin['desv_diaria']:12.4f} {sin['peor_dia']:9.3f} {sin['max_caida_log']:10.3f}")
    informe["sin_ajuste"] = sin
    for nombre, p in pred.items():
        s = simular_tamano(ret_eval, p, objetivo)
        print(f"{nombre:26} {s['exposicion_media']:7.2f} {s['desv_diaria']:12.4f} {s['peor_dia']:9.3f} {s['max_caida_log']:10.3f}")
        informe["modelos"][nombre]["tamano"] = s

    # Multiplicador para mañana (solo informativo; el bot aún no lo consume).
    if "TimesFM 2.5" in pred:
        v_manana = float(previsiones_timesfm(vol, [n])[0])
        v_obj = float(np.median(vol[-365:]))
        mult = float(np.clip(v_obj / max(v_manana, 1e-9), 0.1, 1.0))
        informe["manana"] = {"vol_prevista": v_manana, "vol_objetivo": v_obj, "multiplicador": mult}
        print(f"\nMañana: vol prevista {v_manana:.4f} vs normal {v_obj:.4f} → multiplicador de tamaño {mult:.2f}")

    SALIDA.mkdir(parents=True, exist_ok=True)
    destino = SALIDA / f"{a.simbolo}_{time.strftime('%Y%m%d')}.json"
    destino.write_text(json.dumps(informe, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"\nInforme: {destino}")
    print("Nota: es un estudio de tamaño/riesgo, no de rentabilidad. Una sola muestra de 1 año no demuestra nada definitivo.")


if __name__ == "__main__":
    sys.exit(main())
