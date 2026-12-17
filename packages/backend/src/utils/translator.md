# Traducción sin red

`translateText(text, fromLang)` conserva su interfaz asíncrona ES/PT y recorta la entrada.
Las frases conocidas usan el diccionario local; el resto usa sustituciones locales de palabras,
conservando las palabras desconocidas. La traducción nunca envía texto a proveedores externos;
`GOOGLE_TRANSLATE_API_KEY` no tiene ningún efecto. Una entrada vacía devuelve una cadena vacía.
