# App do Farmacêutico

Aplicativo web (PWA) para a rotina do farmacêutico: tarefas do dia, conferência dos controlados com a câmera do celular, divergências, notas fiscais/eventos do sistema, chamados e notas.

- Funciona sem internet depois de aberto uma vez.
- Os dados ficam **só no aparelho** (IndexedDB). Este repositório guarda apenas o código, nunca dados da loja.
- Backup: no app, **Mais → Backup** (gera um arquivo .json para guardar no Drive/WhatsApp).

## Publicar no GitHub Pages (uma vez)

1. No repositório: **Add file → Upload files** e envie todos os arquivos desta pasta (na raiz, sem subpasta). **Commit changes** na branch `main`.
2. **Settings → Pages → Build and deployment → Source: Deploy from a branch → Branch: `main` / `(root)` → Save.**
3. Em 1 a 2 minutos o app abre em `https://<usuario>.github.io/<repositorio>/`.

## Instalar no celular

Abra o link no Chrome → menu ⋮ → **Instalar app**. Na primeira abertura, toque em **Restaurar backup** e escolha o arquivo de backup.

## Atualizar

Envie os arquivos novos por cima dos antigos. O app avisa “Nova versão disponível” na tela Hoje.
