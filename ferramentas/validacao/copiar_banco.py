"""Copia o banco do Betty para um arquivo de teste, sem tocar no original.

Usa a API de backup do SQLite com o original aberto só para leitura, então a
cópia é consistente mesmo com o app aberto (WAL).

    python -I copiar_banco.py <destino.db> [origem.db]

Sem origem, copia `%APPDATA%\\com.betty.desktop\\betty.db`. O destino vem
primeiro e não pode existir: o script nunca apaga nem sobrescreve arquivos, e
recusa gravar na pasta de dados do Betty. Apague as cópias quando terminar: elas
têm os dados reais da conta.
"""
import os
import sqlite3
import sys
import time

PASTA_DO_BETTY = os.path.realpath(os.path.expandvars(r"%APPDATA%\com.betty.desktop"))

if len(sys.argv) not in (2, 3):
    sys.exit("uso: python -I copiar_banco.py <destino.db> [origem.db]")
destino = os.path.realpath(sys.argv[1])
origem = os.path.realpath(sys.argv[2] if len(sys.argv) > 2 else os.path.join(PASTA_DO_BETTY, "betty.db"))
if os.path.normcase(destino).startswith(os.path.normcase(PASTA_DO_BETTY) + os.sep):
    sys.exit(f"recusado: o destino fica na pasta de dados do Betty ({destino}). O destino vem primeiro.")
if not os.path.isfile(origem):
    sys.exit(f"recusado: a origem não existe ({origem}).")
for sufixo in ("", "-wal", "-shm"):
    if os.path.exists(destino + sufixo):
        sys.exit(f"recusado: {destino + sufixo} já existe. Apague a cópia antiga ou use outro nome.")
inicio = time.time()
fonte = sqlite3.connect(f"file:{origem}?mode=ro", uri=True)
copia = sqlite3.connect(destino)
fonte.backup(copia)
copia.close()
fonte.close()
print(f"copiado: {os.path.getsize(destino) / 1048576:.0f} MB em {time.time() - inicio:.1f} s")
