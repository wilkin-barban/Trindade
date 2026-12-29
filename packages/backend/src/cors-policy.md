# Política de origen del navegador

CORS permite solo `https://trindademassas.com.br`, sin importar `NODE_ENV`.
Los demás orígenes de navegador (incluidos localhost y `null`) no reciben permiso CORS.
Las peticiones nativas sin `Origin` siguen siendo compatibles; la autenticación se exige igual.
CORS no es un cortafuegos de red ni una comprobación de autorización: un origen denegado puede
seguir alcanzando una ruta. HTTPS, el aislamiento del proxy inverso y la red interna del backend
deben imponerse por separado en el despliegue; este cambio local no los verifica.
