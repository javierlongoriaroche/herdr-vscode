# Herdr al estilo de VS Code

Convierte [Herdr](https://herdr.dev) en algo muy parecido a VS Code: archivos a la izquierda, editor en el centro y los chats de tus agentes a la derecha.

![Captura](preview.png)

## Instalar

Necesitas Linux, Herdr (abierto al menos una vez), Git y Node.js 18 o posterior con npm. El instalador descarga TypeScript 7.1.2 (unos 35 MB) en `~/.config/herdr-app/tools/typescript`, fuera de tus proyectos.

```sh
git clone <dirección de este repo> herdr-vscode
cd herdr-vscode
./install.sh
```

Antes de cambiar nada guarda una copia en `~/.config/herdr-app/backups/`. No toca tus terminales, espacios ni sesiones.

| Orden | Qué hace |
| --- | --- |
| `./install.sh` | Instala o actualiza, y activa la disposición |
| `./install.sh --no-theme` | Igual, sin cambiar tu tema de color |
| `./install.sh --account trabajo` | Añade otra cuenta de Claude Code, con el comando `claude-trabajo` |
| `./install.sh --export` | Copia a este repo los cambios hechos en tu ordenador |
| `./install.sh --uninstall` | Lo quita todo y vuelve a la disposición de Herdr |

## Qué incluye

- **Editor** con pestañas, dos editores en paralelo, buscar y reemplazar, colores por lenguaje y recuperación de lo que no se guardó.
- **TypeScript y JavaScript**: definición exacta, todos los usos, tipo y documentación, y sugerencias que añaden el `import`. El servidor se abre la primera vez que lo usas y se cierra tras 10 minutos sin usarlo, o con un clic en «TypeScript» en la barra inferior.
- **Menú superior** como el de VS Code: Archivo, Editar, Selección, Ver, Ir, Ejecutar, Terminal y Ayuda. «Ejecutar» lista los scripts del `package.json`.
- **Menú de Git** («···» en cada worktree y en «Cambios»): pull, push, commit, ramas, remotos, stash, etiquetas, árboles de trabajo y la salida de Git. Cada archivo se puede almacenar provisionalmente o descartar por separado.
- **Commits pendientes** en cada worktree: `↓` por incorporar y `↑` por subir. Al abrir el control de código se consulta el remoto (`git fetch`), y cada 3 minutos mientras siga abierto.
- **Panel inferior** con los problemas de ESLint y una terminal propia de cada space, aparte de los chats de los agentes.
- **Cerrar agentes** desde su lista, con la × de cada fila. Si está trabajando o esperándote, pregunta antes. La conversación se guarda en «Sesiones anteriores».
- **Ocultar spaces** con clic derecho → «Hide». Siguen abiertos, en la sección «Hidden» al final de la lista; el ojo los devuelve a su sitio.
- **Aviso rojo** en la barra inferior cuando un agente te necesita: al pulsarlo, vas a él.
- **Archivos** con iconos Seti y menú de clic derecho.
- **Control de código**: cambios (con su número en el icono), worktrees, ramas y línea de tiempo.
- **Sesiones de Claude**: busca, continúa, renombra y borra chats antiguos, con una cuenta distinta en cada espacio.
- **Importar de VS Code**: convierte tus workspaces y carpetas recientes en spaces, con una pestaña por carpeta.
- **ESLint y Prettier**, con la versión y la configuración de cada proyecto.
- **Tema Kimbie Dark** para toda la ventana.

| Atajo | Acción |
| --- | --- |
| `Ctrl+P` | Abrir un archivo por su nombre |
| `Ctrl+Mayús+F` | Buscar y reemplazar en todos los archivos |
| `Ctrl+F` / `Ctrl+H` / `Ctrl+G` | Buscar, reemplazar o ir a una línea en el archivo |
| `F12` o `Ctrl+Clic` | Ir a la definición (JavaScript y TypeScript) |
| `Alt+←` / `Alt+→` | Atrás y adelante, también con los botones laterales del ratón |
| `Mayús+F12` | Todos los usos |
| `Ctrl+K` `Ctrl+I` | Tipo y documentación de lo que hay bajo el cursor |
| `Ctrl+Espacio` | Sugerencias |
| `Ctrl+\` | Dividir el editor |
| `F10` | Abrir el menú superior desde el editor |
| `Ctrl+Mayús+S` | Guardar como |
| `Alt+↑` / `Alt+↓` | Mover la línea (con `Mayús`, copiarla) |
| `Ctrl+L` / `Ctrl+Mayús+K` | Seleccionar o eliminar la línea |
| `Ctrl+Mayús+7` / `Ctrl+/` | Comentar la línea |
| `Ctrl+ñ` / `` Ctrl+` `` | Terminal bajo el editor |
| `Ctrl+Mayús+AvPág` / `Ctrl+Mayús+RePág` | Space siguiente o anterior, sin pasar por los ocultos |
| `Alt+1` … `Alt+9` | Ir a un space por su posición entre los visibles |
| `Ctrl+Mayús+M` | Problemas de ESLint |
| `Ctrl+Mayús+H` | Sesiones anteriores de Claude |
| `Ctrl+Mayús+I` | Importar workspaces de VS Code |

## Proteger carpetas al reemplazar

Para que «Reemplazar todo» no toque una carpeta, crea `~/.config/herdr-app/vscode.local.json`. Es un ajuste de cada ordenador y no se guarda en el repo.

```json
{ "protect": ["nombre-de-la-carpeta"] }
```

## Usarlo en varios ordenadores

En el ordenador donde hiciste cambios:

```sh
./install.sh --export
git diff
git add -A
git commit -m "Describe el cambio"
git push
```

En los demás: `git pull && ./install.sh`.

`--export` copia los módulos, la disposición, el tema y los atajos de esta configuración. No copia sesiones, cuentas ni otros ajustes tuyos. Aun así, revisa `git diff` antes de subirlo.

## Ten en cuenta

- Probado con Herdr 0.1.21 en Linux. Una versión posterior podría necesitar ajustes. En macOS y Windows no está probado.
- Los módulos ejecutan programas en tu ordenador: `git`, `node`, `gio`, y el ESLint y el Prettier de cada proyecto. Lee el código antes de instalarlo, como con cualquier extensión.
- Al importar se leen los archivos `.code-workspace` de tu carpeta personal y la lista de recientes de VS Code, sin cambiarlos. Los ajustes y extensiones del workspace no se importan, ni las carpetas de otros ordenadores.
- El servidor de TypeScript ocupa más cuanto mayor es el proyecto: más de 1 GB en uno de unos 14.000 archivos. Solo escucha en tu ordenador, y como mucho hay dos abiertos. En los spaces de otros ordenadores no funciona, y `F12` busca por nombre.
- La terminal de abajo sigue abierta aunque ocultes el panel o cierres Herdr. Termina con `exit`, con la papelera del panel o al cerrar su space. No funciona en los spaces de otros ordenadores.
- El panel de sesiones lee `~/.claude` y `~/.claude-*` en tu ordenador, y no envía nada fuera.
- Herdr no trae los colores de TypeScript; se usan los de Go, el más parecido y rápido. Algunas palabras clave y la mayoría de los tipos salen como variables. Los archivos con comillas dentro de expresiones regulares usan otro lenguaje. Se abren sin color los scripts de más de 2.000 líneas y los demás archivos de más de 800.

## Licencia

Apache 2.0. Los créditos están en [NOTICE](NOTICE).
