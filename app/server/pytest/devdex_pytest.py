"""Plugin do pytest que entrega ao DevDex o resultado de cada teste, uma linha JSON por evento."""

import json
import os

_MAX_MESSAGE = 8000
_path = os.environ.get("DEVDEX_TEST_REPORT")
# Com o pytest-xdist, só o processo principal escreve: recebe os resultados de todos.
_active = bool(_path) and "PYTEST_XDIST_WORKER" not in os.environ
_root = os.getcwd()


def _write(**event):
    if _active:
        with open(_path, "a", encoding="utf-8") as file:
            file.write(json.dumps(event) + "\n")


def _inside(path):
    """Caminho relativo ao projeto, ou None se ficar de fora."""
    try:
        relative = os.path.relpath(os.path.join(_root, path), _root).replace(os.sep, "/")
    except ValueError:
        return None
    return None if relative.startswith("../") else relative


def _result(report, outcome):
    path, line = report.nodeid.split("::")[0], None
    if getattr(report, "location", None):
        path, line = report.location[0], (report.location[1] or 0) + 1
    crash = getattr(report.longrepr, "reprcrash", None)
    # A linha que falhou é mais útil do que a do teste, mas só dentro do projeto.
    if crash and _inside(crash.path) == _inside(path):
        line = crash.lineno
    message = "" if outcome == "passed" else report.longreprtext[-_MAX_MESSAGE:]
    _write(id=report.nodeid, outcome=outcome, path=_inside(path), line=line, message=message)


def pytest_collection_finish(session):
    _write(total=len(session.items))


def pytest_collectreport(report):
    if report.failed:
        _result(report, "error")


def pytest_runtest_logreport(report):
    if report.when == "call":
        _result(report, report.outcome)
    elif report.failed:
        _result(report, "error")
    elif report.skipped:
        _result(report, "skipped")
