# Temazos Rooms

Juego de música para jugar en grupo desde el móvil. El moderador abre una canción, todos escriben el año en su móvil y gana quien más se acerca.

Es una web estática (sin compilación) publicada en Vercel. Los datos van por Firebase Realtime Database con inicio de sesión anónimo.

## Cómo se juega

1. **Portada:** escribe tu nombre y crea una sala, o únete con el código o el enlace.
2. **Lobby:** el moderador comparte el enlace o el QR y espera a los jugadores.
3. **Ronda:** el moderador abre la canción e inicia los 35 segundos. Cada jugador envía un año.
4. **Revelar:** se calculan los puntos (3 si aciertas, 2 si fallas por un año, 1 si fallas por dos o tres) y se actualiza el ranking.
5. **Final:** gana quien llega al objetivo del modo (Bala 5, Rápida 10, Liga 20). Si hay empate, se sigue hasta desempatar.

## Archivos

| Archivo | Qué hace |
| :--- | :--- |
| `index.html` | Página única y plantilla de la portada |
| `styles.css` | Estilos |
| `firebase.rules.json` | Copia de las reglas publicadas en Firebase |
| `js/app.js` | Arranque, estado, cambio de vistas y botones |
| `js/ui.js` | Pinta portada, lobby y partida |
| `js/config-view.js` | Pinta la pantalla de configuración del moderador |
| `js/dom.js` | Utilidades de pantalla compartidas |
| `js/room-service.js` | Salas: crear, entrar, presencia, reiniciar, cerrar |
| `js/game-service.js` | Rondas: canción, tiempo, respuestas, puntos |
| `js/playlist-editor.js` | Editor de listas propias (`URL \| AÑO \| TÍTULO`) |
| `js/playlist-sync.js` | Sube las listas propias a la sala |
| `js/prompt-builder.js` | Generador de texto para pedir listas a una IA |
| `js/songs-data.js` | Canciones incluidas y géneros |
| `js/firebase-client.js` | Conexión con Firebase, sesión y reintentos |
| `js/utils.js` | Modos, puntuación y utilidades generales |

## Firebase

- Authentication: activar el proveedor **Anónimo**.
- Realtime Database: en la pestaña Reglas debe estar publicado el contenido de `firebase.rules.json`.

El código está escrito para esas reglas. Lo que imponen:

- Una sala solo se crea si `meta.code` es igual a su código. No se puede borrar: se cierra.
- Solo el moderador cambia la ronda, los puntos y los ajustes.
- Cada jugador solo escribe su propia respuesta y su propia ficha.
- Las listas propias se guardan canción a canción.

Si se cambian las reglas en la consola, hay que actualizar `firebase.rules.json` y revisar el código que escribe en la base de datos (`room-service.js`, `game-service.js`, `playlist-sync.js`).

## Publicación

Vercel publica solo cada vez que se fusiona algo en `main`. No hay paso de compilación.
