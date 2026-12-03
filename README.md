# MadPlan

La agenda de Madrid en un solo sitio: un pipeline de scraping que agrega 26 fuentes
(venues, agregadores, datos abiertos y medios) y una web para explorar los planes
con buscador, filtros, mapa, agenda personal y noticias.

## Cómo funciona

```
tools/*.py  (26 scrapers) ──► outputs/eventos_<fuente>.json   (por fuente)
                              outputs/noticias_<fuente>.json
                                        │
                       tools/scrape_all.py  (merge + dedupe)
                                        │
             ┌──────────────────────────┼──────────────────────────┐
   categorías normalizadas       geocoding cacheado         limpieza imágenes
             └──────────────────────────┼──────────────────────────┘
                                        ▼
             outputs/eventos_web.json + noticias_web.json   (feeds slim para la web)
             outputs/pipeline_diario.json                   (manifest de la ejecución)
```

- Cada scraper escribe en un directorio temporal y tiene un límite de ejecución.
  El pipeline puede reintentar una vez dentro del presupuesto global de 25 min.
  Promueve un snapshot solo si contiene datos vigentes, tomados en esa ejecución,
  con identidad y URLs válidas. Cuando había al menos 10 registros aún vigentes,
  una caída por debajo del 60 % conserva el snapshot anterior. Meetup puede
  aportar un subconjunto de su agenda pública y queda marcado como `partial`.
- El pipeline conserva los dos feeds publicados si falta alguno, si faltan
  campos obligatorios o hay IDs duplicados, o si su volumen baja del 70 % de los
  registros publicados que seguirían vigentes. El run nocturno exige además
  una fuente actualizada en cada feed.
- **Feeds web**: `eventos_web.json` y `noticias_web.json` van minificados, solo con
  planes vigentes, textos acotados y sin imágenes placeholder (~4 MB frente a los
  ~17 MB del feed completo).
- **Imágenes**: si la fuente trae foto real, se usa; si no, la web genera una
  portada plana por categoría (bloque de un primario, un cuadrado de otro color con
  sombra dura y la palabra en Archivo), con fallback automático si una imagen remota
  falla o tarda demasiado.

## Setup

```bash
python -m venv .venv
# PowerShell
.venv\Scripts\Activate.ps1
# bash
source .venv/bin/activate
pip install -r requirements.txt
python -m playwright install chromium
```

## Pipeline de datos

```bash
# Todo: scraping (paralelo) + merge + categorías + geocoding + feeds web
python tools/scrape_all.py

# Reconstruir feeds desde los outputs por fuente ya existentes (sin scrapear)
python tools/scrape_all.py --merge-only

# Saltarse el geocoding (más rápido para pruebas)
python tools/scrape_all.py --merge-only --no-geocode

# Una sola fuente (cada scraper escribe su propio output)
python tools/fever.py
python tools/esmadrid.py
python tools/telemadrid.py   # noticias: outputs/noticias_telemadrid.json
```

Variables útiles:
- `MAD_PLAN_FEVER_MODE=fast` desactiva la resolución de coordenadas de Fever.
- `MAD_PLAN_RENDER_IMAGES=1` activa la extracción de imágenes con navegador en
  Madrid Secreto (lenta; por defecto va apagada porque el merge ya recupera esas
  imágenes desde Fever).

## Frontend

Diseño: cartel constructivista inspirado en [refugiomadrid.com](https://refugiomadrid.com/).
Papel crema `#f1e6c8`, tinta `#0e0e0e` y tres primarios en bloques planos (rojo
`#cc3a2c`, amarillo `#f1b91e`, azul `#2362ab`); Archivo ancha en mayúsculas para los
titulares y Space Grotesk para el texto; esquinas rectas, filetes gruesos y sombras
duras. El logo es una semana de cuatro cuadrados (tres primarios y uno vacío) y esos
cuadrados reaparecen en las portadas sin foto. El tema Noche invierte el cartel
(fondo de tinta, amarillo como acento). La portada tiene el panel «Empieza pronto»,
atajos por tema y la tira de días con recuentos. Los tokens viven en
`frontend_new/src/index.css`. El mapa usa teselas de OpenStreetMap (CARTO exige clave
desde finales de 2026).

```bash
cd frontend_new
npm install
npm run dev        # desarrollo en http://127.0.0.1:5173
npm run build      # bundle de producción en frontend_new/dist
```

Servir el build con los datos en vivo de `outputs/`:

```bash
python serve.py    # http://127.0.0.1:8000
```

Smoke test end-to-end (requiere build previo):

```bash
python tools/smoke_frontend.py
```

## Despliegue (GitHub Pages)

La web es 100 % estática (bundle de Vite + dos JSON), así que **GitHub Pages es
suficiente** — no hace falta Vercel/Netlify. Pasos, una sola vez:

1. En GitHub: **Settings → Pages → Source: "GitHub Actions"**.
2. Lanza el workflow **"Desplegar web (GitHub Pages)"** desde la pestaña
   Actions (o haz cualquier push a `main`).

A partir de ahí la web se redespliega sola: con cada push de código y cada
madrugada tras la actualización de datos (el workflow nocturno incluye un job
de deploy, porque los commits del bot no disparan otros workflows). El build
usa `base: './'`, por lo que funciona igual en `usuario.github.io/mad_plan/`
que en local.

Nota: en un repo privado la web publicada es accesible para cualquiera con la
URL (la restricción de acceso a Pages solo existe en el plan Enterprise). Si
algún día quieres dominio propio o protegerla con contraseña, entonces sí:
Netlify/Vercel (gratis para proyectos personales) o Cloudflare Pages.

## Actualización automática (GitHub Actions)

[El workflow nocturno](.github/workflows/nightly_scrape.yml) está programado a
las **04:15 UTC** y admite lanzamiento manual en Actions. La extracción tiene
un límite de 25 min dentro de un job de 45 min. Pages tiene otros 15 min.
El techo combinado para 31 ejecuciones es **1.860 min**, incluidos ambos jobs.
Los cinco runs anteriores a esta auditoría tardaron entre 12 min 24 s y 22 min
4 s, con despliegue incluido.

Actions guarda exclusivamente los snapshots intermedios y su historial de
salud en caché. La migración lee la caché anterior y recupera el feed web
base desde Git antes de validar. Eventbrite, Ticketmaster y Biblioteca
Nacional tienen además respaldos versionados. Los snapshots envejecen de
acuerdo con las fechas originales de los eventos.

`pipeline_diario.json` recoge el estado del run y el de cada fuente,
incluidos el primer fallo de la racha (`stale_since`), el último refresh
completo (`last_success_at`), la última aportación aceptada
(`last_refresh_at`) y `consecutive_failures`. Actions muestra ese resumen
también cuando el control de publicación bloquea el commit. El job de Pages
usa el SHA validado por el pipeline.

CI usa coordenadas de origen y la caché de geocoding. En local se pueden
completar hasta cinco direcciones por ejecución con el Nominatim existente,
en serie y con un intervalo mínimo de 15,1 s. [Política de Nominatim](https://operations.osmfoundation.org/policies/nominatim/).

`--merge-only` requiere una colección local de snapshots por fuente. Una
copia recién clonada normalmente solo contiene los respaldos versionados.
Los tests de regresión funcionan sin red.

```bash
python -m unittest discover -s tests -v
```

## Fuentes (26)

Planes: Fever, Eventbrite, datos.madrid.es, esMadrid, Madrid Secreto, Wegow, Ticketmaster,
Meetup, RockTheSport, IFEMA, Matadero, Teatros del Canal, Círculo de Bellas Artes,
Casa de México, Espacio Fundación Telefónica, Museo Reina Sofía, Biblioteca
Nacional, Fundación Canal, Fundación MAPFRE y Sala El Sol.

Noticias: Time Out Madrid, Gacetín Madrid, Somos Madrid (elDiario.es), Telemadrid,
Revista Godot y Madrid Secreto (Cultura y Gastronomía). Las cuatro últimas son
RSS o WordPress REST leídos con `tools/news_feeds.py`; cada una se declara en un
fichero corto (`tools/telemadrid.py`, etc.) y guarda solo titular, entradilla,
foto y enlace. El merge deduplica por URL canónica y por titular normalizado.

## Contrato de datos (feed web)

Campos principales de cada plan en `eventos_web.json`:

- Identidad: `id`, `fuente`, `fuentes_relacionadas`
- Contenido: `titulo`, `subtitulo`, `resumen`, `descripcion`, `imagen`
- Clasificación: `categoria_principal_norm`, `categorias_normalizadas` (18 categorías canónicas)
- Lugar: `lugar`, `direccion`, `latitud`, `longitud`
- Precio: `precio`, `moneda`, `es_gratis`
- Fechas: `modo_fecha`, `estado_temporal`, `fecha_inicio`, `fecha_fin`,
  `datetime_inicio`, `proxima_fecha`, `proximo_datetime`, `sort_datetime`,
  `vigente_hasta`, `sesiones` (máx. 8 futuras)
- Enlaces: `url`, `url_compra`, `source_links` (comparativa entre fuentes)

La web recalcula en cliente la "próxima fecha relevante" contra el día actual,
de modo que un feed de hace unos días sigue mostrando fechas correctas.
