"""把窗口状态写进 EchoLoop 数据库，供 D-43 回退测试使用。

用法：py -3 scripts/set-window-state.py '{"x":-6000,"y":-4000,"width":1920,"height":1200,"maximized":false}'
"""

import os
import sqlite3
import sys

db = os.path.expandvars(r"%APPDATA%\com.bingl.echo-loop\echoloop.db")
state = sys.argv[1] if len(sys.argv) > 1 else None
if not state:
    raise SystemExit("missing state json")

conn = sqlite3.connect(db)
conn.execute(
    "INSERT INTO window_state (id, state) VALUES (1, ?) "
    "ON CONFLICT(id) DO UPDATE SET state = excluded.state",
    (state,),
)
conn.commit()
print("state ->", state)