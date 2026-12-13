Dev preview pages (not part of the production build). Run `npx vite --config web/vite.config.ts --port <port>` and open
`http://localhost:<port>/dev/<page>.html`. The API proxy goes to the server on 127.0.0.1:8787 (`VITE_API` env to override).
