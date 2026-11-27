# %% [markdown]
# # jev-trader-es en Google Colab — SOLO dry-run
#
# **Reglas de este cuaderno (ver SECURITY.md):**
# - Aquí **nunca** va una `PRIVATE_KEY`. El bot se niega a arrancar en Colab con una.
# - Los secretos viven en **Secrets** de Colab (icono de la llave, panel izquierdo),
#   con "Acceso desde el cuaderno" activado solo para los que se usan.
# - **No montes Google Drive**: daría a este cuaderno acceso a todos tus archivos.
# - Colab **no es un VPS**: la sesión se corta por inactividad y tiene un máximo de
#   horas según tu plan. Sirve para pruebas en dry-run/paper, no para operar 24/7.
#
# Secrets que usa (ninguno es obligatorio salvo Telegram):
# `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_IDS`, `TYPESAFE_API_KEY` (opcional),
# `GITHUB_TOKEN` (opcional: solo si el repo es privado; token fino de **solo lectura**
# limitado a ese único repositorio).

# %% [markdown]
# ## 1. Configuración (edita solo estas dos líneas)

# %%
import base64
import os
import re
import shutil
import subprocess

REPO_URL = "https://github.com/TU_USUARIO/TU_REPO.git"  # <-- tu repo
COMMIT = ""  # <-- hash COMPLETO (40 car.) del commit que TÚ has revisado

assert re.fullmatch(r"https://github\.com/[\w.-]+/[\w.-]+\.git", REPO_URL), "REPO_URL no válida"
assert re.fullmatch(r"[0-9a-f]{40}", COMMIT), "Pon el hash completo del commit revisado (git rev-parse HEAD)"

# %% [markdown]
# ## 2. Secretos desde Colab Secrets (nunca en el código ni en variables visibles)

# %%
from google.colab import userdata


def secreto(nombre, obligatorio=False):
    try:
        return userdata.get(nombre)
    except Exception:
        if obligatorio:
            raise SystemExit(f"Falta el secreto {nombre} (o no tiene acceso desde el cuaderno).")
        return ""


TELEGRAM_BOT_TOKEN = secreto("TELEGRAM_BOT_TOKEN", obligatorio=True)
TELEGRAM_CHAT_IDS = secreto("TELEGRAM_CHAT_IDS", obligatorio=True)
TYPESAFE_API_KEY = secreto("TYPESAFE_API_KEY")
GITHUB_TOKEN = secreto("GITHUB_TOKEN")

assert re.fullmatch(r"\d+(,\s*\d+)*", TELEGRAM_CHAT_IDS), "TELEGRAM_CHAT_IDS: solo IDs numéricos de usuario separados por comas"
print("Secretos cargados:", [n for n, v in [("telegram", TELEGRAM_BOT_TOKEN), ("chat_ids", TELEGRAM_CHAT_IDS), ("typesafe", TYPESAFE_API_KEY), ("github", GITHUB_TOKEN)] if v])

# %% [markdown]
# ## 3. Descargar el código en la versión exacta que revisaste

# %%
DESTINO = "/content/jev-trader-es"
shutil.rmtree(DESTINO, ignore_errors=True)

git = ["git"]
if GITHUB_TOKEN:
    # La credencial va solo en este comando (no se guarda en .git/config).
    basico = base64.b64encode(f"x-access-token:{GITHUB_TOKEN}".encode()).decode()
    git += ["-c", f"http.https://github.com/.extraheader=AUTHORIZATION: basic {basico}"]

subprocess.run(git + ["clone", "--quiet", REPO_URL, DESTINO], check=True)
subprocess.run(["git", "-C", DESTINO, "checkout", "--quiet", COMMIT], check=True)
cabeza = subprocess.run(["git", "-C", DESTINO, "rev-parse", "HEAD"], capture_output=True, text=True, check=True).stdout.strip()
assert cabeza == COMMIT, f"El commit descargado ({cabeza}) no es el esperado"
print("Código verificado en", cabeza)

# %% [markdown]
# ## 4. Dependencias sin ejecutar scripts de terceros

# %%
nodo = subprocess.run(["node", "-v"], capture_output=True, text=True).stdout.strip()
print("Node", nodo)
assert nodo.startswith("v") and int(nodo[1:].split(".")[0]) >= 20, "Hace falta Node 20+; no instales nada con curl|sh sin revisarlo"

# --ignore-scripts: ningún paquete puede ejecutar código al instalarse.
subprocess.run(["npm", "ci", "--ignore-scripts", "--no-audit", "--no-fund"], cwd=DESTINO, check=True)

# %% [markdown]
# ## 5. Arrancar (dry-run) con un entorno MÍNIMO
# El proceso hijo solo recibe las variables listadas aquí, no todo el entorno de Colab.

# %%
entorno = {
    "PATH": os.environ["PATH"],
    "HOME": os.environ.get("HOME", "/root"),
    "COLAB_RELEASE_TAG": os.environ.get("COLAB_RELEASE_TAG", "colab"),  # activa la guardia anti-PRIVATE_KEY
    "MODELO": "jev" if TYPESAFE_API_KEY else "mock",
    "TYPESAFE_API_KEY": TYPESAFE_API_KEY,
    "VENUE": "simulado",
    "TELEGRAM_BOT_TOKEN": TELEGRAM_BOT_TOKEN,
    "TELEGRAM_CHAT_IDS": TELEGRAM_CHAT_IDS,
    "HOST": "127.0.0.1",
    "DATA_DIR": "/content/datos",
    "ARCHIVO_KILL": "/content/KILL",
    # PRIVATE_KEY: deliberadamente ausente.
}
os.makedirs(entorno["DATA_DIR"], exist_ok=True)
if os.path.exists(entorno["ARCHIVO_KILL"]):
    os.remove(entorno["ARCHIVO_KILL"])

proc = subprocess.Popen(
    ["node_modules/.bin/tsx", "src/index.ts"],
    cwd=DESTINO, env=entorno, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
)
try:
    for linea in proc.stdout:  # el propio bot redacta secretos antes de imprimir
        print(linea, end="")
except KeyboardInterrupt:
    proc.terminate()
    print("\nDetenido.")

# %% [markdown]
# ## 6. Parada de emergencia (ejecuta esta celda desde otra pestaña si hace falta)
# También puedes mandar `/parar` al bot de Telegram.

# %%
open("/content/KILL", "w").close()
print("Archivo KILL creado: el bot parará en el siguiente bloque.")
