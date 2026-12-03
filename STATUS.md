# STATUS

Última revisión de datos: 2026-12-03.

## Primer run del workflow nuevo (2026-12-03)

El [run 47174541693](https://github.com/aleetreny/mad_plan/actions/runs/47174541693),
lanzado a mano tras publicar el rediseño, la auditoría y las noticias nuevas,
terminó bien en 9 min 23 s de scraping y 1 min 10 s de despliegue. Publicó
**3.227 planes** (antes 2.992) y **230 noticias de 6 medios** (antes 108 de 2),
sin errores de publicación.

- 22 de 26 fuentes salieron `ok`. Fever se refrescó de verdad por primera vez
  en un mes: 458 planes vigentes en 464 s, frente al falso éxito de 1 s con 433.
- Las cuatro fuentes de noticias nuevas respondieron desde Actions: Telemadrid
  44, Revista Godot 24, Somos Madrid 21 y Madrid Secreto 14. Time Out dio 51 a
  través de Jina y Gacetín Madrid 76.
- El estado del run es `degraded` por las fuentes que bloquean IPs de
  datacenter, que publican su último dato bueno: Ticketmaster (0 vigentes),
  Eventbrite (487 del respaldo; esta noche falló, como en 19 de las 29
  anteriores) y Biblioteca Nacional (1 del respaldo). Meetup salió `partial`
  con 205.
- El despliegue lanzado por el push falló porque `deploy-pages` no encontró el
  artefacto recién subido; al reintentarlo encontró tres con el mismo nombre.
  El job de Pages del run nocturno publicó la misma versión sin problemas.

## Noticias: fuentes nuevas (2026-12-03)

Se conectan cuatro fuentes de noticias de cultura, ocio y vida en la ciudad.
Todas pasan por `tools/news_feeds.py` (RSS/Atom o WordPress REST, User-Agent
`MadPlanBot` identificado, 1,5 s entre peticiones, de 1 a 4 peticiones por
fuente). Guardan solo titular, entradilla corta (máx. 300 caracteres), foto
principal y enlace, con fechas en Europe/Madrid. Un feed caído, una página
antibot o cero noticias relevantes hacen fallar el scraper, y `scrape_all.py`
conserva el snapshot anterior con los mismos controles que el resto de
fuentes. El merge deduplica entre fuentes por URL canónica y por titular
normalizado.

Muestra real del 03/12 (ventana de 21 días). Las frescuras indican qué
abarca cada feed. Somos Madrid, Telemadrid y Godot respondieron también desde
IP de datacenter, a través del lector de Jina; la API de Madrid Secreto ya
responde en Actions al scraper de planes.

| Fuente | URL probada | Estado | Frescura | Relevancia | Decisión y motivo |
| --- | --- | --- | --- | --- | --- |
| Somos Madrid (elDiario.es) | [Agenda](https://www.eldiario.es/rss/madrid/somos/agenda/) + [general](https://www.eldiario.es/rss/madrid/somos/) | RSS 200 (CloudFront) | Agenda 13 entradas del 19/11 al 01/12; general 79, la última del 03/12 | 21 noticias: la agenda entera y lo que pasa el filtro de ocio de la general (33 políticas y 23 sin señal de ocio fuera). 21/21 con foto 1200×675 y entradilla | **Conectada** (`somos_madrid`). El feed trae el artículo completo; solo se guarda la entradilla. |
| Telemadrid | [Ocio y planes](https://www.telemadrid.es/rss/category/section/1004261/) + [Cultura](https://www.telemadrid.es/rss/category/section/1000002/) | RSS 200 | Ocio 20 entradas del 05/11 al 03/12; Cultura 80 del 12/10 al 03/12 | 44 noticias. Cultura mezcla cultura nacional e internacional y cuela piezas de otras secciones: solo se quedan URLs de cultura, Madrid u ocio con señal de Madrid. Se quitan 3 «Contenido Patrocinado». 44/44 con foto, 28 con entradilla | **Conectada** (`telemadrid`). Algunas fotos de origen miden 480 px. |
| Revista Godot | [WP REST](https://revistagodot.com/wp-json/wp/v2/posts) | JSON 200 | 24 posts en 21 días, el último del 03/12 | Artes escénicas de Madrid. Se excluye «Opinión». 24/24 con foto de 1024 px y entradilla | **Conectada** (`revista_godot`). Una respuesta tardó 70 s; el job tiene 240 s. |
| Madrid Secreto (Cultura y Gastronomía) | [WP REST](https://madridsecreto.co/wp-json/wp/v2/posts) | JSON 200 | 14 posts en 21 días, el último del 03/12 | Excluye `que-hacer` (ya entra como planes) y `promocionado`, y los reportajes de casas de famosos. 14/14 con foto webp de 1024 px; 5 con entradilla, porque 9 extractos venían vacíos o cosidos con los ladillos | **Conectada** (`madrid_secreto_noticias`). |
| Madridiario | [Cultura y ocio](https://www.madridiario.es/rss/seccion/49/) | RSS 200 (Cloudflare) | 20 entradas del 27/11 al 03/12 | Relevante | **Descartada**. El RSS no trae entradilla (solo «Leer»). Las fotos de `/fotos/` responden 403 `cf-mitigated: challenge` también con UA de navegador y Chromium no las carga, y los artículos piden el reto de Cloudflare: quedaría solo el titular. |
| Diario de Madrid (Ayuntamiento) | [Feed](https://diario.madrid.es/feed/) | 403 Akamai | — | Institucional | **Descartada**. Akamai deniega el acceso a clientes que no son navegador, incluida la portada. |
| Comunidad de Madrid | [rss.xml](https://www.comunidad.madrid/rss.xml) | RSS 200 | 10 entradas en 5 horas | Notas de prensa institucionales (sanidad, empleo) | **Descartada**. Sin sección de cultura y una ventana demasiado corta para una lectura diaria. |
| Europa Press Madrid | [ch=289](https://www.europapress.es/rss/rss.aspx?ch=289) | RSS 200 | 10 entradas en 7 horas | Predomina la política | **Descartada**. La ejecución nocturna solo vería una mañana. |
| El País Madrid | [feed de Madrid](https://feeds.elpais.com/mrss-s/pages/ep/site/elpais.com/section/espana/subsection/madrid/portada) | 404 | — | — | **Descartada**. El feed no existe y el medio tiene muro de pago. |
| El Mundo Madrid | [madrid.xml](https://e00-elmundo.uecdn.es/elmundo/rss/madrid.xml) | RSS 200 | 51 entradas en 5 días | Predomina la política | **Descartada**. Muro de pago (Premium). |
| Metrópoli (El Mundo) | [metropoli.xml](https://www.elmundo.es/rss/googlenews/metropoli.xml) | RSS 200 | 54 entradas, 29 en 21 días | Gastronomía de alcance nacional (Michelin, vinos) | **Descartada**. Muro de pago de El Mundo y poco foco en Madrid. |
| ABC Madrid | [espana/madrid](https://www.abc.es/rss/2.0/espana/madrid/) | RSS 200 | 25 entradas en día y medio | 5 de ocio tras el filtro | **Descartada**. ABC Premium y volumen bajo de ocio. |
| 20minutos Madrid | [rss/madrid](https://www.20minutos.es/rss/madrid/) | RSS 200 (CloudFront) | 49 entradas, 42 en 21 días | 17 pasan el filtro, con fugas de urbanismo y sanidad | **Descartada por ahora** (reserva). Gratuita, pero sus temas de ocio repiten los de Somos Madrid y Telemadrid. |
| Cadena SER Madrid | [Arc, comunidad-de-madrid](https://cadenaser.com/arc/outboundfeeds/rss/category/comunidad-de-madrid/?outputType=xml) | RSS 200 vacío | 0 entradas | — | **Descartada**. Sin feed útil; `/radio-madrid/` no anuncia RSS. |
| Condé Nast Traveler | [feed](https://www.traveler.es/feed/rss) | RSS 200 | 30 entradas del 27/11 al 03/12 | Viajes nacionales e internacionales; casi nada de Madrid (`/tag/madrid` da 404) | **Descartada**. |
| esMadrid, CentroCentro, Matadero, Conde Duque | Portadas | 200 sin RSS anunciado | — | Programación de recintos | **Descartadas**. Sin feed de noticias; esMadrid y Matadero ya entran como planes. |

Límites conocidos: el dedupe solo une titulares idénticos tras normalizar, así
que una misma historia contada por dos medios sale dos veces (en la muestra,
el premio del Teatro Real en Godot y Telemadrid). Las categorías de las
noticias salen del clasificador común de planes, que da prioridad a Música
cuando el texto dice «musical».

## Auditoría de datos 2026-12-03

El [run nocturno 47029826262](https://github.com/aleetreny/mad_plan/actions/runs/47029826262)
publicó 2.992 planes y 108 noticias con seis fallos explícitos. El código de
ese run también podía contar como éxito la reutilización de un fichero viejo.
En local se reprodujo el fallo de Fever y se contrastaron los 22 orígenes.
Las cifras de las fuentes son tamaños de snapshot previo al dedupe, no
estimaciones de todo el catálogo. La columna CI recoge lo reportado por el
run anterior, incluido su respaldo en las fuentes fallidas.

| Fuente | CI 03/12 | Auditoría local | Evidencia y decisión |
| --- | ---: | ---: | --- |
| Biblioteca Nacional | 1, 403 | 1 de respaldo | La [agenda BNE](https://www.bne.es/es/agenda) lista más actividades en diciembre. El scraper directo también recibe la pantalla de verificación en local. Se conserva el respaldo de julio y caduca según sus fechas; la cobertura sigue abierta. |
| Casa de México | 31 | 31 | [Oca](https://www.casademexico.es/cine-en-casa-de-mexico/porque-usted-lo-pidio-oca/) coincide en fecha y recinto. El campo de lugar podía incluir frases de la sinopsis. Ahora restringe la sala a etiquetas breves; dirección oficial en Alberto Aguilera 20. |
| Círculo de Bellas Artes | 27 | 30 | [Ciento volando](https://www.circulobellasartes.com/humanidades/ciento-volando/) coincide como ciclo, con portada propia. El número de filas representa la agenda recogida y no plazas disponibles. |
| Datos Madrid | 1.470 | 1.470 de 1.491 filas brutas | El [Circo Price](https://www.madrid.es/portales/munimadrid/es/Circo-Price-en-Navidad/?vgnextchannel=7911f073808fe410VgnVCM2000000c205a0aRCRD&vgnextfmt=default&vgnextoid=368e62fd12e51a10VgnVCM200000f921e388RCRD) coincide del 20/11 al 06/01 y en Ronda de Atocha 35. Arreglada la exclusión del 24/12 y 31/12. La ficha anuncia 14 €, pero el JSON público omite importe y venta de ese evento. El acceso directo a la ficha municipal de la fila respondió 403. |
| esMadrid | 119 | 122 | [Coro de estancias](https://www.madridcitytourism.com/agenda/coro-estancias-x-ana-almagro-teatros-canal) coincide con el programa de Canal y su Janto. Se unifica el identificador de compra específico para deduplicarlo. El sitio redirige a Madrid City Tourism. |
| Espacio Fundación Telefónica | 10, 401 | 7 de 8 fichas | La [agenda HTML](https://espacio.fundaciontelefonica.com/events/lista/) y las exposiciones sustituyen el REST privado. [Carne y Arena](https://espacio.fundaciontelefonica.com/evento/carne-y-arena-alejandro-g-inarritu/) abarca del 04/12 al 14/02 aunque el calendario de reserva muestre solo los primeros días. Solo se marca gratis con evidencia explícita. |
| Eventbrite | 487 | 492, 475 con hora | La sección pública de artes sirve 20 resultados por página. [ART1NDER](https://www.eventbrite.it/e/art1nder-madrid-tickets-2005029781049) confirma las 19:00 y el recinto; la hora está en el estado de la lista y se perdía en su JSON-LD. Se excluyen cancelados y online identificados. El precio queda vacío si la lista no lo publica, aunque la ficha tenga tarifa. |
| Fever | 433, falso éxito reproducido | 460 | El [listado](https://feverup.com/es/madrid/que-hacer) señala 250 planes para la página general; las categorías añaden planes. El nuevo identificador de estado y sus filtros vuelven a leerse. [Palacio Real](https://feverup.com/m/141988) coincide en título, recinto y precio desde 18 €. La disponibilidad y el primer pase pueden cambiar durante el día. |
| Fundación Canal | 2 | 2 | [Concierto de Navidad](https://www.fundacioncanal.com/ciclo-musica-camara/) confirma el ciclo del auditorio y enlace de venta de la Fundación. |
| Fundación MAPFRE | 1, sin datos nuevos | 3 de 3 | La [agenda de Recoletos](https://www.fundacionmapfre.org/arte-y-cultura/exposiciones/sala-recoletos/) muestra tres exposiciones. Corregidos UTF-8 y fechas visibles; [Minor White](https://www.fundacionmapfre.org/arte-y-cultura/exposiciones/sala-recoletos/exposicion-minor-white-madrid/) marca 3 € y el rango 24/09–10/01 en la web, mientras su esquema da 1970. |
| Gacetín Madrid | 71 | 75 | [Luces de Sol](https://gacetinmadrid.com/2026/12/02/regresa-jueves-puerta-sol-luz-sonido-diario-navidad/) coincide en título, foto y fecha editorial del 02/12. |
| IFEMA | 38 | 38 | [Camper & Caravan](https://www.ifema.es/madrid-expo-camper-caravan) confirma 04–08/12 y enlace del organizador. Se elimina la tarjeta corporativa repetida como foto. |
| Madrid Secreto | 392 | 391 en el run integral | [Parque navideño de Getafe](https://madridsecreto.co/esta-localidad-del-sur-de-madrid-tendra-un-parque-de-navidad-con-acceso-gratis-y-un-belen-playmobil-de-12-metros/) expuso dos deficiencias: fechas «del … al …» reducidas al primer día y domicilios prestados de otros bloques. Se corrigieron el parser de rangos y la asociación de direcciones. |
| Matadero | 154 | 156 | [Al compás de Dobemol](https://www.mataderomadrid.org/programacion/al-compas-de-dobemol-2) confirma taller de temporada y reserva en Casa del Lector. Las fechas representan la oferta de la actividad, con horarios solo cuando se pueden extraer de la fuente. |
| Meetup | 404, 403 | 49 de 53 entradas únicas, parcial | [Agenda pública de Madrid](https://www.meetup.com/find/es--madrid/). GraphQL da 403 también en local. Se integran las entradas públicas con las del último snapshot aún vigentes, con prioridad por ID para lo nuevo. La [carrera de Retiro](https://www.meetup.com/retirorunning/events/317413968/) confirma las 19:00. |
| Museo Reina Sofía | 28 | 28 | [Arte en Libertad](https://www.museoreinasofia.es/actividad/arte-libertad-miusic/) coincide en título, punto de encuentro y reserva aplicable al programa. |
| RockTheSport | 50 | 49 | Se usan alias de [fichas oficiales](https://www.rockthesport.com/es/evento/xlv-trofeo-akiles), hora local en el campo específico del API y tarifas públicas. El Trofeo Akiles sale a las 09:30 y ofrece inscripción desde 15 €. La clasificación principal pasa a Deportes. |
| Sala El Sol | 31 | 30 | [La Capital del Perreo](https://salaelsol.com/eventos/la-capital-del-perreo/) muestra 23:59 y enlace a DICE. Se trata esa hora como inicio real y se distingue una función nocturna de su hora de cierre. |
| Teatros del Canal | 63, endpoint roto | 76 enlaces y 76 planes | Migración a [CDCM](https://www.cdcm.madrid/teatroscanal/programacion), incluidas páginas adicionales del botón «Mostrar más». [Cibeles](https://www.cdcm.madrid/teatroscanal/espectaculo/cibeles-ritual) confirma fechas, días sin función, tarifas desde 9 € y venta. El concierto de villancicos figura gratis el 11/12 a las 12:30. Se conservan IDs antiguos cuando coincide el slug o la referencia de venta. |
| Ticketmaster | 27, 403 | 88 | El [listado de Madrid](https://www.ticketmaster.es/discover/madrid?language=es-es&page=0) responde en local. Algunas fichas enlazan a Universe y no ofrecen texto verificable en el HTML inicial. Una muestra de ficha de Ticketmaster respondió 401 y el acceso del runner sigue pendiente. Se conserva el respaldo. |
| Time Out | 60, reutilización posible | 21 | Se verificó el [nuevo listado](https://www.timeout.es/temas/noticias-madrid) y la lectura por Jina del artículo de floristerías del 03/12. El scraper existente conserva artículos vigentes y el orquestador comprueba que haya al menos una noticia refrescada. |
| Wegow | 6 | 6 | [Dire Straits Tribute](https://www.wegow.com/es/conciertos/concierto-de-dire-straits-tribute-en-madrid-palacio-vistalegre-arena) confirma Palacio Vistalegre y 21:30 en el contenido visible. El esquema de la página discrepa en una hora y su precio cero no demuestra acceso gratuito. Se conserva el dato de la agenda y la tarifa queda desconocida. |

La ejecución integral aislada con Fever en modo rápido y caché geográfica
tardó 8 min 44 s: **20 fuentes completas, Meetup parcial y BNE en respaldo**.
Pasó los controles con 3.128 planes y 96 noticias. Tras las últimas correcciones,
el merge aislado validó **3.145 planes y 96 noticias**. La prueba de publicación
con un único evento y cero noticias dejó ambos feeds previos idénticos.
Las correcciones de hora, lugar y tarifa se verificaron también con las
fichas y scrapers individuales. El run integral se ejecutó en macOS; el historial de GitHub
Actions es la evidencia disponible del comportamiento desde datacenter.
El primer run del workflow modificado está resumido al principio. El
GET de las imágenes de muestra devolvió contenido de imagen salvo en Wegow
y Fundación Canal, donde respondió 403. El feed conserva esas URLs de portada
y la web puede usar su cubierta de reserva si fallan en el navegador.

## Novedades 2026-07-15

- **Fallo del refresh nocturno corregido**: la caché de Actions pisaba el
  respaldo versionado de las fuentes bloqueadas (la web se quedó en 2.040
  planes y el bot llegó a commitear un eventbrite vacío).
  `tools/reconcile_fallbacks.py` corre tras el cache-restore y antes del
  commit: gana siempre el snapshot más fresco y no vacío. Eventbrite además
  ya no escribe `[]` al venir bloqueado.
- **Deep-link por plan** (`?plan=<id>`): compartible, restaurable, y el botón
  Compartir envía el enlace de madplan con el detalle abierto.
- Filtro **"Mañana"**, precios de agregadores como **"desde X €"**, botón
  **"Cerca de mí"** en el mapa (geolocalización con degradación elegante),
  popup de venue con lista completa, skeletons de carga, focus trap en el
  modal y **PWA** (manifest + iconos + og:image para compartir).

## Producción

- Web publicada: https://aleetreny.github.io/mad_plan/ (GitHub Pages, fuente
  "GitHub Actions"). Se redespliega con cada push a main y tras el scrape
  nocturno de las 04:15 UTC.
- Primer run nocturno en CI: OK (12,5 min, 19/22 fuentes). eventbrite,
  ticketmaster y biblioteca_nacional bloquean IPs de datacenter → pasan a
  cloudscraper y su último scrape bueno queda versionado como respaldo, así
  el feed no los pierde aunque CI no pueda scrapearlos.
- Fix post-lanzamiento: el modal de detalle se abría detrás del mapa
  (z-index de Leaflet vs overlays) — contenedor del mapa con `isolate` y
  overlays a z-1100/1200; reproducido en la web publicada y verificado.

## QA 2026-07-14 — fallos encontrados y corregidos

- **Fechas**: los planes de rango "en curso" se ordenaban por su fecha de
  clausura; la hora mostrada podía venir de una sesión ya caducada; los
  programas municipales eternos decían "hasta 2032"; los planes editoriales
  sin fecha decían "Fecha por confirmar" (ahora "Cuando quieras"); los eventos
  puntuales con hora sobrevivían hasta medianoche tras empezar (ahora caducan
  a las 3 h). `resolveEventDates` es ahora consciente de `modo_fecha`.
- **Mapa**: 137 eventos con dirección genérica apilados en Puerta del Sol
  (geocoding genérico eliminado y coords sin venue concreto anuladas); 67
  eventos con coordenadas fuera de Madrid (anuladas); venues con 50+ eventos
  bajo un marcador que solo abría uno (ahora un marcador por sitio con lista
  de planes en el popup).
- **Variedad**: ~320 tarjetas duplicadas fusionadas — mismo evento recurrente
  en fechas distintas (una tarjeta con sesiones), títulos reordenados o
  subconjunto el mismo día, variantes de nombre del mismo venue, duplicados
  inglés/español de Matadero (scraper filtra `/schedule/`); portada
  diversificada (máx. 2 tarjetas seguidas de la misma categoría).
- **Búsqueda**: insensible a acentos ("musica" = "música") y multi-palabra
  con AND ("jazz retiro").
- **Otros**: 147 títulos EN MAYÚSCULAS pasados a sentence-case; el quiz ya
  ordena resultados también con solo un vibe elegido; los destacados excluyen
  artículos editoriales sin fecha; contador de agenda coherente con los planes
  aún vigentes.

## Estado del producto

- **Pipeline**: 26 scrapers en `tools/` (20 de planes y 6 de noticias), orquestados por `tools/scrape_all.py` en
  subprocesos aislados con timeout duro, un reintento y conservación del último
  output bueno por fuente. El merge aplica dedupe multi-fuente, categorías
  normalizadas (18 canónicas), geocoding cacheado (solo caché en CI y hasta 5 consultas
  nuevas por ejecución local) y emite feeds web slim y minificados.
- **Frontend** (`frontend_new/`, React + Vite + Tailwind 4): tres vistas (Planes,
  Mapa, Noticias) con buscador, filtros por fecha/categoría/fuente/zona (la zona
  filtra por distancia geográfica real), quiz de preferencias, agenda persistente,
  modal con "cómo llegar" y "añadir al calendario", y tema Auto/Día/Noche.
- **Imágenes**: foto real de la fuente cuando existe; portada plana por
  categoría (bloque de color plano) cuando falta, falla o tarda >8 s. Se
  eliminaron los placeholders de Unsplash.
- **Diseño (2026-12-03)**: cartel constructivista inspirado en refugiomadrid.com
  (papel crema, tinta, rojo/amarillo/azul planos, Archivo + Space Grotesk, esquinas
  rectas y sombras duras). Logo de cuatro cuadrados en semana, sin «Madrid» debajo.
  Portada con titular, buscador, atajos por tema, tira de días con recuentos y panel
  «Empieza pronto» con los próximos planes con hora; banda amarilla con el
  cuestionario; mapa con panel lateral y ranking de sitios; barra inferior en móvil;
  tema Auto/Día/Noche (Noche invierte el cartel). Mapa en OpenStreetMap.
- **Automatización**: workflow diario de GitHub Actions (04:15 UTC) con tope de
  45 min de scraping y 15 min de Pages; al ser un repo público, los runners
  estándar no gastan minutos del plan.
  Commitea `eventos_web.json`, `noticias_web.json`,
  `pipeline_diario.json` y `geocode_cache.json`; los outputs por fuente se
  conservan entre ejecuciones con `actions/cache`.

## Auditoría anterior de fuentes (2026-07-13)

Todas las fuentes verificadas contra la web real:

| Fuente | Estado | Notas |
| --- | --- | --- |
| matadero, teatros_canal, circulo_bellas_artes, ifema, casa_mexico, telefonica, sala_el_sol | OK | volumen normal |
| museo_reina_sofia, biblioteca_nacional, fundacion_canal, fundacion_mapfre | OK | poca agenda en verano (1-8 items reales) |
| fever, eventbrite, wegow, ticketmaster, datos_madrid, rockthesport, meetup | OK | volumen alto |
| esmadrid | ARREGLADO | timeouts intermitentes → reintentos con backoff y descubrimiento tolerante a fallos |
| madrid_secreto | ARREGLADO | tardaba >10 min por renders de Playwright → render opcional vía `MAD_PLAN_RENDER_IMAGES` |
| timeout, gacetin_madrid (noticias) | OK | ~170 noticias recientes |

## Decisiones de producto vigentes

- Fuentes primarias de venue por delante de agregadores; los agregadores se
  quedan solo si su merge real enriquece precio, fecha, venue o categoría.
- Toda nueva fuente entra por `normalize_plan_records` y se juzga por su merge
  frente a Fever, Eventbrite, datos.madrid y Madrid Secreto.
- Candidatas de segunda ola: La Casa Encendida, CaixaForum Madrid.
- Descartadas tras validación como fuentes de planes: Sapos y Princesas, Somos Madrid, somoschueca.com,
  madridfree.com, madriddiario.es, guiadelocio.com, verydiferente.com. Somos Madrid
  sí aporta noticias desde 2026-12-03.

## Cómo verificar

1. `python tools/scrape_all.py` (pipeline completo) o `--merge-only` para rehacer feeds.
2. `cd frontend_new && npm run build`
3. `python serve.py` → http://127.0.0.1:8000
4. `python tools/smoke_frontend.py` (E2E con Playwright).
