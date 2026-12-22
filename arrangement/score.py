"""Finite, pure Tidal score reader. Artist source is data, never a GHCi script."""

import hashlib
import os
from pathlib import Path
import re
import stat

MAX_SOURCE_BYTES = 256 * 1024
MAX_LINE = 8192
MAX_MINI = 1024
MAX_TOKENS = 4096
MAX_DEPTH = 64

HELPERS = {
    "Work2/TidalCycles/boot/Functions.hs": "64a16074b8eaba0255e326347a0f04bfb8fccaef56b70565f9fa7ca6a6b721c4",
    "Work2/TidalCycles/boot/Rhythms.hs": "3e3e0c72a274c42514fb867fb8ca02d56f0f3f9615138a25c8c256216e106608",
    "Work2/TidalCycles/boot/Shortcuts.hs": "8dc899c8f7bcc33249dc2a4e3a605fda351b5f28502dbd713a32bb420a35e52e",
    "Work2/TidalCycles/boot/Parameters.hs": "401dbcd2a6d437b6b2754e51cf0844d8d793cacec4d183ea9a516e6151bbb7e3",
    "Work2/homo_deus/audio/TidalCycles/Parameters.hs": "a37f33353e1b34b960c86376919f1768184f2bc36966fc88455c6349ac58f86a",
}

# Pure stock operations. In particular 'start' is the installed Tidal
# function, whose behavior is retained by leaving the name unmodified.
STOCK = set("""
slow fast cat mask range saw sine cosine tri square rand irand scale choose
gain hpf pan room size octave lpf s note n start end speed sustain
shape stut silence struct begin attack release delay delaytime
every iter rev cut legato
""".split())

RESERVED = set("""
case class data default deriving do else foreign if import in infix infixl infixr
instance let module newtype of then type where
""".split())
IDENTIFIER = re.compile(r"[a-zA-Z_][a-zA-Z0-9_']*")
TOKEN = re.compile(r'"[a-zA-Z0-9_ .,:~!*/%?<>\[\]()+@#|-]*"|[0-9]+(?:\.[0-9]+)?|[a-zA-Z_][a-zA-Z0-9_\']*|[()\[\],$#*/+\-]')
LANE = re.compile(r"d([1-9]|1[0-6])\s+(.+)")
ONCE = re.compile(r"once\s+(.+)")
BINDING = re.compile(r"let\s+([a-z][a-zA-Z0-9_']*)\s*=\s*(.+)")
SECTION = re.compile(r"let\s+sec\s+xs\s*=\s*sections\s+([1-9][0-9]{0,3})\s+xs")
SKIP = (
    re.compile(r"resetCycles"),
    re.compile(r"setcps\s+\([0-9]+(?:\.[0-9]+)?(?:\s*/\s*[0-9]+(?:\.[0-9]+)?){0,3}\)"),
    re.compile(r'setLength\s+"[0-9]+:[0-9]{2}"'),
    re.compile(r"setCyclesPerSection\s+[0-9]+"),
)


def read_text(path):
    """Read one bounded regular UTF-8 input without evaluating it."""
    path = Path(path)
    try:
        # Nonblocking open prevents a FIFO from hanging before fstat.
        fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW)
        with os.fdopen(fd, "rb") as stream:
            info = os.fstat(stream.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_size > MAX_SOURCE_BYTES:
                raise ValueError(f"not a bounded regular source file: {path}")
            data = stream.read(MAX_SOURCE_BYTES + 1)
        if len(data) > MAX_SOURCE_BYTES:
            raise ValueError(f"source file too large: {path}")
        return data.decode("utf-8")
    except (OSError, UnicodeError) as error:
        raise ValueError(f"cannot read source {path}: {error}") from error


def _helper_commands(home=None):
    """Resolve reviewed definitions against current source bytes."""
    home = Path.home() if home is None else Path(home)
    sources = {}
    for relative, expected in HELPERS.items():
        source = read_text(home / relative)
        if hashlib.sha256(source.encode("utf-8")).hexdigest() != expected:
            raise ValueError(f"unsupported helper revision: {relative}")
        sources[relative] = source

    functions, rhythms, shortcuts, parameters, lights = sources.values()
    fixed = {
        "sections n xs = slow n $ cat $ map (fast n) xs":
            "sections n xs = slow n $ cat $ map (fast n) xs",
        "fillL n p q\n  | n <= 0    = p\n  | n == 1    = q\n  | otherwise = every' (pure n) (pure (n - 1)) (const q) p":
            "fillL n p q = if n <= 0 then p else if n == 1 then q else every' (pure n) (pure (n - 1)) (const q) p",
        "dropL n p = fillL n p silence": "dropL n p = fillL n p silence",
        "drumFrom name drum = s (name ++| drum)": "drumFrom name drum = s (name ++| drum)",
    }
    commands = []
    names = set()
    for original, definition in fixed.items():
        if original not in functions:
            raise ValueError("reviewed function definition missing")
        commands.append("let " + definition)
        names.add(definition.split()[0])
    for name, source, expected in (("st", rhythms, "struct"), ("z", shortcuts, "silence")):
        if not re.search(rf"(?m)^\s*{name}\s*=\s*{expected}\s*$", source):
            raise ValueError(f"reviewed definition missing: {name}")
        commands.append(f"let {name} = {expected}")
        names.add(name)

    for line in rhythms.splitlines():
        match = re.fullmatch(r'\s*(?:let )?(\w+)\s*=\s*("[~ 0-9*\[\]]+")\s*::\s*Pattern Bool\s*', line)
        if match:
            name, literal = match.groups()
            commands.append(f"let {name} = {literal} :: Pattern Bool")
            names.add(name)
    for source in (parameters, lights):
        for line in source.splitlines():
            match = re.fullmatch(
                r'\s*(?:let )?(\w+)\s*=\s*(p[IFS] "[a-zA-Z0-9_]+"|\(0x[0-9A-Fa-f]+\)|\([0-9]+\)|[0-9]+)\s*(?:--.*)?',
                line,
            )
            if match:
                name, rhs = match.groups()
                # Only reviewed classes of parameter and color/model constants.
                if (name not in {"tanh", "slope", "white", "red", "cyan", "amber", "blue", "green", "orange", "magenta",
                                 "synth", "freq", "fade", "engine", "mu", "windchange", "windrq"}
                        and not name.startswith(("hd", "m_", "lo_", "b_", "c_"))):
                    continue
                if name in names:
                    raise ValueError(f"duplicate helper definition: {name}")
                commands.append(f"let {name} = {rhs}")
                names.add(name)
    stateful = 'hdfromseq a b = pStateList "hdfrom" ("hdfrom" ++ show (a, b)) (map VF (if a <= b then [a..b] else [a,a-1..b]))'
    if stateful not in lights:
        raise ValueError("reviewed stateful helper missing")
    commands.append("let " + stateful)
    names.add("hdfromseq")
    return commands, names


def _strip_comment(line):
    """Ignore line comments only outside the mini-notation string."""
    quoted = False
    for index, character in enumerate(line):
        if character == '"':
            quoted = not quoted
        if not quoted and line[index:index + 2] == "--":
            # Only a dash run outside a larger symbolic operator starts a comment.
            before = line[index - 1:index] if index else ""
            after = line[index:].lstrip("-")[:1]
            if any(c in r"\!#$%&*+./<=>?@^|~:" or not c.isascii() for c in before + after):
                raise ValueError("unsupported operator at comment boundary")
            return line[:index].rstrip()
    if quoted:
        raise ValueError("unterminated mini-notation string")
    return line.rstrip()


def _expression(value, allowed, locals_, *, single=False):
    tokens = []
    stack = []
    offset = 0
    numeric_end = None
    while offset < len(value):
        if value[offset].isspace():
            offset += 1
            continue
        if single and tokens and not stack:
            raise ValueError("use $ or parentheses for a compound lane expression")
        match = TOKEN.match(value, offset)
        if not match:
            raise ValueError(f"unsupported expression token near {value[offset:offset+20]!r}")
        token = match.group()
        if numeric_end == offset and IDENTIFIER.fullmatch(token):
            raise ValueError("adjacent numeric and identifier tokens")
        offset = match.end()
        if token.startswith('"'):
            if len(token) > MAX_MINI:
                raise ValueError("mini-notation string too large")
        elif IDENTIFIER.fullmatch(token):
            if token in locals_:
                token = locals_[token]
            elif token not in allowed:
                raise ValueError(f"unknown pure identifier: {token}")
        elif token[0].isdigit():
            if len(token) > 16:
                raise ValueError("numeric literal too large")
            numeric_end = offset
        elif token in ("(", "["):
            stack.append(token)
            if len(stack) > MAX_DEPTH:
                raise ValueError("expression nesting too deep")
        elif token in (")", "]"):
            if not stack or stack.pop() != {")": "(", "]": "["}[token]:
                raise ValueError("unbalanced expression")
        tokens.append(token)
        if len(tokens) > MAX_TOKENS:
            raise ValueError("expression too large")
    if stack or not tokens:
        raise ValueError("empty or unbalanced expression")
    # Tokens are regenerated as single-line Haskell. A space between
    # every token prevents accidental comment or operator construction.
    return " ".join(tokens)


def _statements(source):
    """Read top-level declarations and lanes in a flat do block."""
    if len(source.encode("utf-8")) > MAX_SOURCE_BYTES:
        raise ValueError("score too large")
    current = None
    chunks = []
    do_indent = None
    inside_do = False
    group = 0
    for line in source.splitlines():
        if len(line) > MAX_LINE or "\t" in line:
            raise ValueError("unsupported line length or tab indentation")
        line = _strip_comment(line)
        if not line.strip():
            continue
        indent = len(line) - len(line.lstrip(" "))
        body = line.strip()
        if current and indent > current[0]:
            chunks.append(body)
            continue
        if current:
            yield current[1], " ".join(chunks), current[2]
            current = None
        if indent == 0:
            if inside_do and do_indent is None:
                raise ValueError("empty do block")
            inside_do = False
            do_indent = None
            if body == "do":
                inside_do = True
                group += 1
                continue
        elif inside_do:
            if do_indent is None:
                do_indent = indent
            if indent != do_indent or not (LANE.fullmatch(body) or ONCE.fullmatch(body)):
                raise ValueError(f"unsupported do statement: {body!r}")
        else:
            raise ValueError(f"unexpected indentation: {body!r}")
        current = (indent, body, group if inside_do else 0)
        chunks = [body]
    if current:
        yield current[1], " ".join(chunks), current[2]
    if inside_do and do_indent is None:
        raise ValueError("empty do block")


def compile_program(source, setup):
    """Compile a bounded supported score into pure definitions and track expressions."""
    commands, helpers = _helper_commands()
    allowed = STOCK | helpers
    locals_ = {}
    entries = []
    for text, is_setup in ((setup, True), (source, False)):
        for first, statement, group in _statements(text):
            if any(pattern.fullmatch(statement) for pattern in SKIP):
                continue
            section = SECTION.fullmatch(statement)
            if section:
                if "sec" in locals_:
                    raise ValueError("duplicate sec definition")
                locals_["sec"] = "arrLocal_sec"
                commands.append(f"let arrLocal_sec xs = sections {section[1]} xs")
                continue
            binding = BINDING.fullmatch(statement)
            if binding:
                name, rhs = binding.groups()
                if name in RESERVED or name in allowed or name in locals_ or LANE.fullmatch(name + " x"):
                    raise ValueError(f"duplicate or reserved helper name: {name}")
                translated = _expression(rhs, allowed, locals_)
                local_name = "arrLocal_" + name
                locals_[name] = local_name
                commands.append(f"let {local_name} = {translated}")
                continue
            lane = LANE.fullmatch(statement)
            if lane and not is_setup:
                track, rhs = "d" + lane[1], lane[2]
                prefix = rhs.startswith("$")
                entries.append((track, _expression(rhs[1:] if prefix else rhs, allowed, locals_, single=not prefix), group))
                continue
            once = ONCE.fullmatch(statement)
            if once and not is_setup:
                rhs = once[1]
                prefix = rhs.startswith("$")
                entries.append(("once", _expression(rhs[1:] if prefix else rhs, allowed, locals_, single=not prefix), group))
                continue
            raise ValueError(f"unsupported statement: {first!r}")
    if not entries:
        raise ValueError("score contains no lane assignments")
    return commands, entries


def compile_score(source: str, setup: str) -> tuple[list[str], dict[str, str]]:
    """Compile a flat score without ambiguous untimed statements."""
    commands, entries = compile_program(source, setup)
    lanes = {}
    for key, expression, _ in entries:
        if key == "once":
            raise ValueError("once requires an authored cue schedule")
        if key in lanes:
            raise ValueError(f"multiple assignments to {key}")
        lanes[key] = expression
    return commands, lanes
