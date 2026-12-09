# ./backend/console.py

import logging
import sys
import threading

log = logging.getLogger(__name__)
HELP = """Команды консоли:
  users                         - список пользователей
  add <логин> <пароль>          - добавить пользователя
  admin <логин>                 - назначить администратора
  del <логин>                   - удалить пользователя
  rename <старый> <новый>       - изменить логин
  passwd <логин> <пароль>       - изменить пароль и сбросить сессии
  migrate <от_кого> <кому>      - перенести точки и маршруты
  clear <логин>                 - удалить точки и территории
  backup [путь]                 - создать резервную копию
  backups                       - список резервных копий
  restore <путь>                - восстановить базу
  logs [N]                      - последние попытки входа
  help                          - показать справку
  exit                          - остановить сервер"""



def run_command(db, line):
    parts = line.strip().split()
    if not parts:
        return True
    command = parts[0].lower()
    args = parts[1:]
    if command in {"exit", "quit"}:
        return False
    if command in {"help", "?"}:
        print(HELP)
    elif command == "users":
        for user in db.list_users():
            status = " [смените пароль]" if user["passwordChangeRequired"] else ""
            print(f'#{user["id"]} {user["username"]} [{user["role"]}]{status}')
    elif command == "add" and len(args) >= 2:
        db.create_user(args[0], " ".join(args[1:]))
        print("Пользователь добавлен.")
    elif command == "admin" and len(args) == 1:
        if db.make_admin(args[0]):
            print("Пользователь назначен администратором.")
        else:
            print("Пользователь не найден.")
    elif command == "del" and len(args) == 1:
        print("Удалён." if db.delete_user(args[0]) else "Пользователь не найден.")
    elif command == "rename" and len(args) == 2:
        print(db.rename_user(*args))
    elif command == "passwd" and len(args) >= 2:
        db.change_user_password(args[0], " ".join(args[1:]))
        print("Пароль обновлён, сессии сброшены.")
    elif command == "migrate" and len(args) == 2:
        print(db.migrate_user_data(*args))
    elif command == "clear" and len(args) == 1:
        print(db.clear_user_items(args[0]))
    elif command == "backup":
        print(db.backup_database(" ".join(args) or None))
    elif command == "backups":
        for backup in db.list_backups():
            print(backup)
    elif command == "restore" and args:
        print(db.restore_database(" ".join(args)))
    elif command == "logs" and len(args) <= 1:
        limit = int(args[0]) if args else 20
        for entry in db.list_login_logs(limit):
            print(entry)
    else:
        print("Проверьте команду и аргументы. Справка: help")

    return True


def start_console(db, stop_server):
    if not sys.stdin.isatty():
        return

    def read_commands():
        print(HELP)
        while True:
            try:
                line = input("stalkmap> ")
            except (EOFError, OSError):
                return
            try:
                if not run_command(db, line):
                    stop_server()

                    return
            except Exception as error:
                print(f"Ошибка: {error}")
                log.debug("Console command failed", exc_info=True)

    thread = threading.Thread(target=read_commands, name="admin-console", daemon=True)
    thread.start()
