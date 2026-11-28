"""Griffe extension: translate the reST bits of ArrayLab docstrings into Markdown.

The library's docstrings are written for Sphinx (``.. math::`` blocks, ``:math:`` roles,
``:class:`` / ``:func:`` roles, underlined section titles, ``::`` literal blocks).
mkdocstrings renders docstrings as Markdown, so before they are parsed this extension
rewrites them into syntax that ``pymdownx.arithmatex`` (generic mode) and Python-Markdown
understand:

* ``.. math:: expr`` and indented ``.. math::`` blocks  ->  ``$$ ... $$`` display blocks
* ``:math:`expr```                                        ->  ``$expr$``
* ``:class:`~pkg.Name``` / ``:func:`` / ``:mod:``         ->  ``Name`` as inline code
* ``Title`` + ``-----`` section titles                     ->  bold paragraph
* ``name: description`` lines under *Parameters*         ->  bullet list
* ``text::`` + indented block                             ->  fenced Python code block

It is registered in ``mkdocs.yml`` under the python handler's ``extensions`` option.
"""

from __future__ import annotations

import re
from typing import Any

import griffe

_MATH_ROLE = re.compile(r":math:`([^`]+)`")
_XREF_ROLE = re.compile(r":(?:class|func|mod|meth|attr|obj|data|exc):`~?([^`]+)`")
_DIRECTIVE = re.compile(r"^(\s*)\.\. math::\s*(.*)$")
_UNDERLINE = re.compile(r"^\s*-{3,}\s*$")
_PARAM = re.compile(r"^([A-Za-z_][\w, ]*):\s*(.*)$")


def _indent(line: str) -> int:
    return len(line) - len(line.lstrip())


def _block(lines: list[str], i: int, base: int) -> tuple[list[str], int]:
    """Collect lines after index i that are blank or indented deeper than ``base``."""
    out: list[str] = []
    j = i + 1
    while j < len(lines) and (not lines[j].strip() or _indent(lines[j]) > base):
        out.append(lines[j])
        j += 1
    while out and not out[-1].strip():
        out.pop()
        j -= 1
    return out, j


def convert(text: str) -> str:
    lines = text.splitlines()
    out: list[str] = []
    in_params = False
    i = 0
    while i < len(lines):
        line = lines[i]
        m = _DIRECTIVE.match(line)
        if m:  # display math
            pad, first = m.group(1), m.group(2).strip()
            body, j = _block(lines, i, len(pad))
            expr = [first] if first else []
            expr += [b.strip() for b in body if b.strip()]
            out += ["", f"{pad}$$", *(f"{pad}{e}" for e in expr), f"{pad}$$", ""]
            i = j
            continue
        if line.rstrip().endswith("::") and not line.strip().startswith(".."):  # literal block
            pad = " " * _indent(line)
            body, j = _block(lines, i, _indent(line))
            if body:
                head = line.rstrip()[:-2].rstrip()
                code = [b[_indent(line) + 4:] if b.strip() else "" for b in body]
                while code and not code[0].strip():
                    code.pop(0)
                out += [f"{head}:" if head.strip() else "", "", f"{pad}```python",
                        *(pad + c for c in code), f"{pad}```", ""]
                i = j
                continue
        if i + 1 < len(lines) and line.strip() and _UNDERLINE.match(lines[i + 1]) \
                and len(lines[i + 1].strip()) >= len(line.strip()):  # section title
            title = line.strip()
            in_params = title.lower() in ("parameters", "attributes", "outputs")
            out += ["", f"{' ' * _indent(line)}**{title}**", ""]
            i += 2
            continue
        if in_params:
            if not line.strip():
                pass
            elif _indent(line) == 0 and (pm := _PARAM.match(line)):
                names = ", ".join(f"`{n.strip()}`" for n in pm.group(1).split(","))
                line = f"- {names}: {pm.group(2)}".rstrip()
            elif _indent(line) > 0:
                line = "  " + line.strip()
            else:
                in_params = False
        out.append(line)
        i += 1
    text = "\n".join(out)
    text = _MATH_ROLE.sub(lambda m: f"${m.group(1).strip()}$", text)
    text = _XREF_ROLE.sub(lambda m: f"`{m.group(1).split('.')[-1]}`", text)
    return re.sub(r"\n{3,}", "\n\n", text).strip("\n")


class RstMath(griffe.Extension):
    """Rewrite each object's docstring once it has been loaded."""

    def on_instance(self, *, obj: griffe.Object, **kwargs: Any) -> None:
        if obj.docstring is not None:
            obj.docstring.value = convert(obj.docstring.value)
