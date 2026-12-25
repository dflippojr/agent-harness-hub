"""The contract's fields against the daemon's published OpenAPI document (#269, agent-ops#637 stage 5).

agent-harness publishes `tools/openapi/openapi.json`: every route it serves, most of them with a documented model.
`check()` walks one contract endpoint (endpoints.py) beside its operation in that document and names every field the
contract lists that the document does not: a request field, a query field, or a field of a success reply, at any
depth. Only names are compared, and whether an object's `maxProperties` leaves room for them (#297). Types,
nullability and required-ness stay with the `[daemon]` cases, which hold the contract to the real daemon's answers.

Two things are not failures but *unchecked*, and `check()` lists them apart:

- a path whose success replies are still undocumented (an empty schema, `{}`): agent-harness#1017 left some;
- a place inside a documented reply that the document leaves open (an object with no properties, or a map whose value
  has no schema) while the contract names fields beneath it.

Error replies are not compared: the document has only FastAPI's 422 there, and every refusal shares ERROR.
"""

from __future__ import annotations

import json
import re
from collections import Counter
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from .endpoints import Endpoint
from .shapes import Enum, ListOf, MapOf, Obj, Shape, Union, _Scalar

DOCUMENT = Path("tools") / "openapi" / "openapi.json"
METHODS = ("get", "put", "post", "delete", "patch")
NO_ROOM = "no room under maxProperties"
UNCOMPARED = "is not compared; extend tests/contract/openapi.py"

# The schema forms the walk models (owner decision on #271, option A). Annotations and value-only constraints may sit
# beside any of them: they never add or remove a field name.
ANNOTATIONS = frozenset({
    "title", "description", "default", "examples", "example", "deprecated", "readOnly", "writeOnly", "format",
    "const", "enum", "pattern", "minLength", "maxLength", "minimum", "maximum", "exclusiveMinimum",
    "exclusiveMaximum", "multipleOf", "minItems", "maxItems", "uniqueItems", "contentMediaType", "contentEncoding"})
FORMS = {
    "object": frozenset({"type", "properties", "additionalProperties", "required", "maxProperties"}),
    "array": frozenset({"type", "items"}),
    **dict.fromkeys(("string", "integer", "number", "boolean", "null"), frozenset({"type"})),
}
UNIONS = ("anyOf", "oneOf")


@dataclass
class Result:
    documented: bool = True  # False: a success reply the contract reads has no schema yet
    missing: list[str] = field(default_factory=list)  # contract fields the document lacks: each one fails
    unchecked: list[str] = field(default_factory=list)  # contract fields beneath a place the document leaves open
    # Places the walk met a schema form it does not model (allOf, a union beside structural keywords, ...): each fails
    # (check() adds them to `missing`), whichever anyOf or oneOf branch the rest of the walk settles on.
    uncompared: list[str] = field(default_factory=list)


def load(src: Path) -> dict[str, Any]:
    """The OpenAPI document of an agent-harness checkout."""
    return json.loads((src / DOCUMENT).read_text(encoding="utf-8"))


def normal(path: str) -> str:
    """The Hub and the daemon name path parameters differently; only their places matter."""
    return re.sub(r"{[^}]*}", "{}", path)


def operation(doc: dict[str, Any], key: str) -> dict[str, Any] | None:
    method, path = key.split(" ", 1)
    for doc_path, item in doc.get("paths", {}).items():
        if normal(doc_path) == normal(path) and method.lower() in item:
            return item[method.lower()]
    return None


def check(doc: dict[str, Any], key: str, endpoint: Endpoint) -> Result:
    op = operation(doc, key)
    if op is None:
        return Result(missing=[f"{key}: not in the daemon's OpenAPI document"])
    result = Result()
    walker = _Walker(doc.get("components", {}).get("schemas", {}), result)
    if endpoint.request is not None:
        body = op.get("requestBody", {}).get("content", {}).get("application/json", {}).get("schema")
        if body is None:
            result.missing += [f"request $.{name}: the operation takes no body"
                               for name in sorted(_names(endpoint.request))]
        else:
            walker.compare(endpoint.request, body, "request $")
    if isinstance(endpoint.params, Obj):
        query = {p["name"] for p in op.get("parameters", []) if p.get("in") == "query"}
        result.missing += [f"query {name}" for name in sorted(endpoint.params.fields() - query)]
    # Each contract success status on its own, with no early return (review round 4, #271): the request's, the
    # query's and every uncompared entry always count, whatever the replies are.
    replies = op.get("responses", {})
    for status, shape in endpoint.responses.items():
        if status >= 400:
            continue
        reply = replies.get(str(status))
        if reply is None:
            result.missing.append(f"{status}: not a documented reply status")
            continue
        if shape is None:
            continue  # the contract reads no body here
        content = reply.get("content") or {}
        if not content:
            result.missing.append(f"{status} $: documented with no body")
        elif "application/json" not in content:
            result.missing.append(f"{status} $: documented without a JSON body")
        elif (schema := content["application/json"].get("schema", {})) == {}:
            # Still undocumented (agent-harness#1017): nothing to hold this reply to.
            result.documented = False
            result.unchecked.append(f"{status} $: undocumented reply")
        else:
            walker.compare(shape, schema, f"{status} $")
    result.missing += [entry for entry in dict.fromkeys(result.uncompared) if entry not in result.missing]
    return result


def _names(shape: Shape | None) -> set[str]:
    """The field names a shape lists at its top level."""
    if isinstance(shape, Obj):
        return shape.fields()
    if isinstance(shape, Union):
        return set().union(*(_names(o) for o in shape.options))
    return set()


def _names_fields(shape: Shape | None) -> bool:
    """Whether the shape lists any field name at any depth: only then can the document be missing one."""
    return _reads(shape, maps=False)


def _reads(shape: Shape | None, *, maps: bool = True) -> bool:
    """Whether the walk has anything to compare in the shape: a field name at any depth, or (`maps`) a map, which needs
    room for a key whatever its values are."""
    if isinstance(shape, Obj):
        return bool(shape.fields())
    if isinstance(shape, Union):
        return any(_reads(o, maps=maps) for o in shape.options)
    if isinstance(shape, ListOf):
        return _reads(shape.item, maps=maps)
    if isinstance(shape, MapOf):
        return maps or _reads(shape.value, maps=maps)
    return False


class _Walker:
    def __init__(self, schemas: dict[str, Any], result: Result):
        self.schemas, self.result = schemas, result
        self.dropped = False

    def alternatives(self, schema: Any, where: str) -> list[dict[str, Any]]:
        """Each schema a value may match: every anyOf or oneOf branch (for field names a oneOf is an anyOf).

        The one place the walk reads a schema's form. It compares only the forms in FORMS, a lone $ref, and a lone
        anyOf or oneOf: a hand interpretation of anything else lost a constraint in each of three review rounds
        (#271), and the daemon's document uses nothing else (test_the_daemon_document_uses_only_modeled_forms). Any
        other form, at any hop of a $ref chain or in any branch, is recorded as uncompared, which fails the endpoint,
        and offers no alternative to compare against. A boolean schema is modeled: `true` is open (it is `{}`), and
        `false` admits no value, so it offers no alternative either (compare() then misses every name beneath it)."""
        seen = set()
        while True:
            if schema is True:
                return [{}]
            if schema is False:
                return []
            form = unmodeled(schema)
            if form:
                self.result.uncompared.append(f"{where}: {form} {UNCOMPARED}")
                return []
            if "$ref" not in schema:
                break
            ref = schema["$ref"]
            if ref in seen:
                raise ValueError(f"circular $ref {ref}")
            seen.add(ref)
            schema = self.schemas[ref.rsplit("/", 1)[-1]]
        for word in UNIONS:
            if word in schema:
                return [alt for part in schema[word] for alt in self.alternatives(part, where)]
        return [schema]

    def compare(self, shape: Shape | None, schema: Any, where: str) -> None:
        if shape is None or isinstance(shape, _Scalar | Enum) or not _reads(shape):
            return
        if isinstance(shape, Union):
            for option in shape.options:
                self.compare(option, schema, where)
            return
        before = len(self.result.uncompared)
        alts = self.alternatives(schema, where)
        # A branch here was unmodeled: the value may well be that branch, so the others' kind is no mismatch.
        self.dropped = len(self.result.uncompared) > before
        if not alts:
            if not self.dropped:  # every alternative is `false`: no value can be here
                self.result.missing += _beneath(shape, where)
            return  # otherwise an unmodeled form, already recorded as uncompared
        if isinstance(shape, Obj):
            self._obj(shape, alts, where)
        elif isinstance(shape, ListOf):
            items = [alt["items"] for alt in alts if alt.get("type") == "array" and "items" in alt]
            self._branch(shape.item, items, alts, "array", f"{where}[]")
        elif isinstance(shape, MapOf):
            maps = [alt for alt in alts if alt.get("type") in ("object", None)]
            if maps and all(_limit(alt) == 0 for alt in maps):
                if not self.dropped:
                    self.result.missing.append(f"{where}.*: {NO_ROOM} 0")
                return
            if not _names_fields(shape):
                return
            alts = [alt for alt in alts if _limit(alt) != 0]
            # a closed object with no properties is a map that admits no value
            values = [_map_value(alt) or False for alt in alts
                      if _map_value(alt) or (_closed(alt) and not alt.get("properties"))]
            self._branch(shape.value, values, alts, "object", f"{where}.*")

    def _branch(self, inner: Shape, schemas: list[Any], alts: list[dict[str, Any]], kind: str, where: str) -> None:
        """Into a list's items or a map's values: the alternative that misses fewest wins."""
        if not schemas:
            if any(_open(alt, kind) for alt in alts):
                self.result.unchecked.append(f"{where}: the document leaves it open")
            elif not self.dropped:
                self.result.missing.append(f"{where.rstrip('.*[]')}: not an {kind} in the document")
            return
        self._best([lambda r, s=s: _Walker(self.schemas, r).compare(inner, s, where) for s in schemas])

    def _obj(self, shape: Obj, alts: list[dict[str, Any]], where: str) -> None:
        def no_room(alt: dict[str, Any], names: set[str]) -> list[str]:
            return [f"{where}.{name}: {NO_ROOM} {_limit(alt)}" for name in sorted(names)]

        def left_open(alt: dict[str, Any]):
            crowded = _crowded(alt, shape)

            def run(result: Result) -> None:
                result.missing += no_room(alt, crowded)
                if names := ", ".join(sorted(shape.fields() - crowded)):
                    result.unchecked.append(f"{where}: the document leaves it open ({names})")
            return run

        objects = [alt for alt in alts if alt.get("properties") or _map_value(alt) or _closed(alt)]
        if not objects:
            if opened := [alt for alt in alts if _open(alt, "object")]:
                self._best([left_open(alt) for alt in opened])
            elif not self.dropped:
                self.result.missing.append(f"{where}: not an object in the document")
            return

        def against(alt: dict[str, Any]):
            props, rest, crowded = alt.get("properties", {}), _map_value(alt), _crowded(alt, shape)

            def run(result: Result) -> None:
                walker = _Walker(self.schemas, result)
                result.missing += no_room(alt, crowded)
                for name in sorted(shape.fields() - crowded):
                    schema = props.get(name, rest)
                    if schema is None or walker.never(schema):
                        result.missing.append(f"{where}.{name}")
                    else:
                        walker.compare((shape.required | shape.optional)[name], schema, f"{where}.{name}")
            return run

        self._best([against(alt) for alt in objects])

    def never(self, schema: Any) -> bool:
        """Whether a schema, through its $ref chain, is `false`: a field under it cannot be sent."""
        seen = set()
        while isinstance(schema, dict) and set(schema) - ANNOTATIONS == {"$ref"} and schema["$ref"] not in seen:
            seen.add(schema["$ref"])
            schema = self.schemas.get(schema["$ref"].rsplit("/", 1)[-1])
        return schema is False

    def _best(self, runs) -> None:
        results = []
        for run in runs:
            result = Result()
            run(result)
            results.append(result)
        best = min(results, key=lambda r: (len(r.missing), len(r.unchecked)))
        self.result.missing += best.missing
        self.result.unchecked += best.unchecked
        self.result.uncompared += [entry for r in results for entry in r.uncompared]  # every branch's, not the best's


def unmodeled(schema: Any) -> str | None:
    """The form of one schema node, when the walk does not model it: None for a modeled form."""
    if isinstance(schema, bool):
        return None
    if not isinstance(schema, dict):
        kind = {str: "a string", list: "a list", type(None): "null"}.get(type(schema), "a number")
        return f"{kind} where a schema belongs"
    keys = set(schema) - ANNOTATIONS
    if "allOf" in keys:
        return "allOf"
    if "$ref" in keys:
        return f"$ref beside {', '.join(sorted(keys - {'$ref'}))}" if keys - {"$ref"} else None
    unions = [word for word in UNIONS if word in keys]
    if len(unions) > 1:
        return "anyOf beside oneOf"
    if unions:
        rest = keys - {unions[0], "discriminator"}
        return f"{unions[0]} beside {', '.join(sorted(rest))}" if rest else None
    kind = schema.get("type")
    if kind is None:
        kind = "object" if keys & FORMS["object"] else None
    elif not isinstance(kind, str) or kind not in FORMS:
        return f"type {json.dumps(kind)}"
    extra = keys - (FORMS[kind] if kind else frozenset())
    if kind == "object" and "additionalProperties" in keys and not isinstance(schema["additionalProperties"],
                                                                                bool | dict):
        extra.add("additionalProperties")
    if kind == "object" and "maxProperties" in keys and (type(schema["maxProperties"]) is not int
                                                         or schema["maxProperties"] < 0):
        extra.add("maxProperties")
    if not extra:
        return None
    name = kind or "untyped"
    return f"{', '.join(sorted(extra))} in {'an' if name[0] in 'aeiou' else 'a'} {name} schema"


def schema_nodes(doc: dict[str, Any]):
    """Every schema node in a document: its components, and each operation's parameters, request bodies and replies,
    at every depth a schema keyword nests one. An object's boolean `additionalProperties` is part of the object's form,
    not a node of its own."""
    def walk(node: Any):
        yield node
        if not isinstance(node, dict):
            return
        for word in ("allOf", "anyOf", "oneOf", "prefixItems"):
            for part in node.get(word) or []:
                yield from walk(part)
        for word in ("properties", "patternProperties", "$defs", "definitions"):
            for part in (node.get(word) or {}).values():
                yield from walk(part)
        if isinstance(node.get("additionalProperties"), dict):
            yield from walk(node["additionalProperties"])
        for word in ("items", "not", "if", "then", "else", "contains", "propertyNames"):
            if word in node:
                yield from walk(node[word])

    for schema in doc.get("components", {}).get("schemas", {}).values():
        yield from walk(schema)
    for item in doc.get("paths", {}).values():
        for op in item.values():
            if not isinstance(op, dict):
                continue
            media = [*op.get("requestBody", {}).get("content", {}).values(),
                     *(m for reply in op.get("responses", {}).values() for m in (reply.get("content") or {}).values())]
            for holder in [*op.get("parameters", []), *media]:
                if "schema" in holder:
                    yield from walk(holder["schema"])


def unmodeled_forms(doc: dict[str, Any]) -> Counter:
    """Every schema form in a document the walk does not model, counted."""
    return Counter(form for node in schema_nodes(doc) if (form := unmodeled(node)))


def boolean_schemas(doc: dict[str, Any]) -> int:
    """How many schema nodes are `true` or `false`."""
    return sum(isinstance(node, bool) for node in schema_nodes(doc))


def bodyless_replies(doc: dict[str, Any]) -> Counter:
    """The documented success replies with no content, counted by status."""
    return Counter(status for item in doc.get("paths", {}).values() for op in item.values() if isinstance(op, dict)
                   for status, reply in op.get("responses", {}).items()
                   if status.startswith("2") and not reply.get("content"))


def _beneath(shape: Shape | None, where: str) -> list[str]:
    """Every contract name directly beneath a place that admits no value."""
    if isinstance(shape, Obj):
        return [f"{where}.{name}" for name in sorted(shape.fields())]
    if isinstance(shape, Union):
        return list(dict.fromkeys(path for option in shape.options for path in _beneath(option, where)))
    if isinstance(shape, ListOf):
        return _beneath(shape.item, f"{where}[]")
    if isinstance(shape, MapOf):
        return _beneath(shape.value, f"{where}.*")
    return []


def _map_value(schema: dict[str, Any]) -> dict[str, Any] | None:
    """The schema of every value of an object whose keys are data, if the document gives one."""
    value = schema.get("additionalProperties")
    return value if isinstance(value, dict) and value else None


def _limit(schema: dict[str, Any]) -> int | None:
    """The most fields an object may hold, if the document sets a limit."""
    return schema.get("maxProperties")


def _crowded(schema: dict[str, Any], shape: Obj) -> set[str]:
    """The contract's fields that an object's `maxProperties` leaves no room for. Every required field, the contract's
    or the document's, is always there, so a field fits only if the limit holds it and all of those. Optional fields
    are each judged alone: the contract never says that two of them come together."""
    limit = _limit(schema)
    if limit is None:
        return set()
    always = {*shape.required, *schema.get("required", ())}
    return {name for name in shape.fields() if len(always | {name}) > limit}


def _closed(schema: dict[str, Any]) -> bool:
    """An object the document closes: it names every field it may have, and may name none."""
    return schema.get("additionalProperties") is False


def _open(schema: dict[str, Any], kind: str) -> bool:
    """A place the document leaves open: no schema at all, or a value of the right kind with nothing inside."""
    if not schema:
        return True
    if schema.get("type") not in (kind, None):
        return False
    if kind == "array":
        return not schema.get("items")
    return not schema.get("properties") and not _map_value(schema) and not _closed(schema)
