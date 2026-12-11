# OboMontajes

Motor `tm` (Python, `uv run tm …`) para los montajes de viaje: renderiza con el motor nativo (`tm/native`, Swift) y
con Remotion (`render/`), que es la vista previa de la app y el plan B. Cómo se dirige un montaje está en la skill
(`skill/obomontajes/`); aquí, cómo se trabaja en el motor.

- Tests: `uv run pytest -q` es la pasada rápida (sin renders de verdad, en 4 procesos); `uv run pytest -q -m ""`, la
  completa, antes de cada commit; un test suelto, con `-n 0`. Y `cd app && npm test` y
  `cd render && npm test`. Test primero, y verlo fallar.
- Un test que renderiza con Remotion de verdad se marca `@pytest.mark.slow`; si no, falla. La lógica (lo que calcula
  tm: tiempos, curvas, props, estados) se prueba sin render: con `prepare`, la mezcla de `tests/mixdown.py` o el
  Remotion falso (`no_remotion`). El test medido de una técnica nueva (paso 2) es un render de verdad y va en la lenta.
- La fototeca de Fotos es de solo lectura y su material no sale del ordenador. Única excepción: el botón «Guardar en
  Fotos» de la app añade el montaje final al álbum «Montajes» cuando quien la usa lo pulsa (solo añade; nunca cambia
  ni borra).

## Implementar algo nuevo

Se parte de lo mejor que ya hacen otros, no de una idea propia. Vale para todo lo nuevo: una técnica de montaje
(rampa, fundido, estabilizado, mezcla), cómo se elige la música, cómo se detecta un plano movido, cómo se estructura
un resumen. Casi siempre hay alguien que lo hace muy bien: se copia bien, se adapta y se mide.

1. **Buscar el estado del arte**: cómo lo resuelven las referencias de primer nivel (Premiere, Final Cut, Resolve,
   apps como Quik o Memories de Fotos, la literatura de montaje), en sus fuentes oficiales. Qué controlan, qué
   valores usan por defecto y por qué. Decir a Albert qué se toma de cada una y citar las fuentes. Si no hay
   referencia clara, decirlo.
2. **Escribir el test que mide lo que se ve**, sobre material sintético en el que la magnitud se pueda leer
   fotograma a fotograma (p. ej. un borde que avanza a velocidad fija dice de qué segundo sale cada fotograma), y
   verlo fallar con el código de antes. «El fotograma existe» o «dura lo que toca» no basta.
3. **Implementar y medir.** Comparar la medida con la curva o el valor teórico; si hay dientes o saltos, no está
   hecho. Una gráfica medida-contra-teórica es la prueba que se enseña.
4. **Una muestra corta antes de rehacer el montaje entero**, con el plano donde más se nota, para que Albert la vea.
5. **Dejarlo escrito:** la regla en `references/editing-rules.md` (*<nombre>, <proyecto>*), el campo en
   `references/edit-spec.md`, y cambiar la clave de caché de los intermedios en `tm/render.py` si cambia cómo se
   generan.

Lo aprendido con las rampas de velocidad: con ffmpeg, partir un clip en tramos (`trim` + `concat`) pierde fotogramas
y reinicia los filtros con memoria (`tmix`) en cada tramo, y eso se ve como tirones. Lo que necesita precisión de
fotograma se calcula fotograma a fotograma (`tm/prep.py:_retime`).
