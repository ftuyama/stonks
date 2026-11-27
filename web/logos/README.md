# Logos dos ativos

Coloque aqui os logos para o painel usá-los automaticamente. O arquivo deve ter o
ticker como nome e uma destas extensões:

```
web/logos/BBAS3.png
web/logos/IVVB11.svg
```

O `stonks build` detecta os arquivos e grava o caminho em `web/data.json`. Sem arquivo,
a interface mostra um monograma colorido com as iniciais do ticker.

Os arquivos ficam locais de propósito: a página não faz requisições externas no
navegador.
