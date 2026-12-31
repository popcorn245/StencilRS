//! Syntactic port of Stencil's `propTypeFromTSType`
//! (`decorators-to-static/prop-decorator.ts:275-376`).
//!
//! Stencil asks the TypeChecker for the prop's type and checks its flags: a union counts as
//! string / number / boolean when any member does, more than one of those is `any`, and none
//! of them is `unknown`. Here the same rules run over the written annotation, or over the
//! initializer the way TypeScript would infer it.
//!
//! Two modes, chosen by whether `Locals` has a resolver:
//! - single-file (Stencil's `transpileSync`): only same-file names resolve; imports and globals
//!   such as `Date` are unresolved, which TypeScript types as `any`.
//! - build-accurate (`stencil build`): relative imports are followed, and lib types (`Date`,
//!   `Record<…>`, `HTMLElement`, …) are object types, so `unknown`.

use oxc::ast::ast::{
    Expression, ObjectPropertyKind, PropertyKey, TSEnumDeclaration, TSLiteral, TSSignature, TSType,
    TSTypeName, TSTypeOperatorOperator, TSTypeQueryExprName, TSTypeReference, UnaryOperator,
};
use oxc::span::{GetSpan, Span};

use crate::locals::{LocalType, LocalValue, Locals, ThisMember};
use crate::meta::PropType;

#[derive(Debug, Default, Clone, Copy)]
pub struct Flags {
    any: bool,
    string: bool,
    number: bool,
    boolean: bool,
}

impl Flags {
    const ANY: Flags = Flags {
        any: true,
        string: false,
        number: false,
        boolean: false,
    };
    const STRING: Flags = Flags {
        any: false,
        string: true,
        number: false,
        boolean: false,
    };
    const NUMBER: Flags = Flags {
        any: false,
        string: false,
        number: true,
        boolean: false,
    };
    const BOOLEAN: Flags = Flags {
        any: false,
        string: false,
        number: false,
        boolean: true,
    };
    const NONE: Flags = Flags {
        any: false,
        string: false,
        number: false,
        boolean: false,
    };

    fn merge(&mut self, other: Flags) {
        self.any |= other.any;
        self.string |= other.string;
        self.number |= other.number;
        self.boolean |= other.boolean;
    }

    pub fn into_prop_type(self) -> PropType {
        if self.any {
            return PropType::Any;
        }
        match (self.string, self.number, self.boolean) {
            (true, false, false) => PropType::String,
            (false, true, false) => PropType::Number,
            (false, false, true) => PropType::Boolean,
            (false, false, false) => PropType::Unknown,
            _ => PropType::Any,
        }
    }

    fn from_prop_type(t: PropType) -> Flags {
        match t {
            PropType::Any => Flags::ANY,
            PropType::String => Flags::STRING,
            PropType::Number => Flags::NUMBER,
            PropType::Boolean => Flags::BOOLEAN,
            PropType::Unknown => Flags::NONE,
        }
    }
}

const MAX_DEPTH: u8 = 16;

/// Classify a prop from its written type annotation.
pub fn classify_annotation(ty: &TSType, locals: &Locals) -> PropType {
    annotation_at(ty, locals, 0)
}

/// `classify_annotation` partway through a walk. The depth carries on from the caller, so a cycle
/// that runs through an annotation (`let x: typeof y; const y = x;`) still reaches `MAX_DEPTH`
/// and gives `any`, as TypeScript does after reporting the circularity.
fn annotation_at(ty: &TSType, locals: &Locals, depth: u8) -> PropType {
    flags_of(ty, locals, depth).into_prop_type()
}

/// A prop with no annotation: its widened initializer type, and how `typeToString` prints it
/// (`complexType.original`).
pub fn classify_initializer(
    init: Option<&Expression>,
    locals: &Locals,
    source: &str,
) -> (PropType, String) {
    match init {
        // No annotation and no initializer is an implicit `any`.
        None => (PropType::Any, "any".into()),
        Some(e) => infer(e, locals, source, 0),
    }
}

/// The widened type of an expression, and how it prints.
pub fn infer_expression(e: &Expression, locals: &Locals, source: &str) -> (PropType, String) {
    infer(e, locals, source, 0)
}

/// Flags of a type name as it resolves from this module (alias, enum, interface, import, lib).
pub fn name_flags(name: &str, locals: &Locals) -> Flags {
    identifier_flags(name, &[], locals, 0)
}

/// Flags of `keyof <name>`.
pub fn keyof_name_flags(name: &str, locals: &Locals) -> Flags {
    keyof_identifier(name, locals, 0)
}

fn named(t: PropType) -> (PropType, String) {
    let name = match t {
        PropType::Any => "any",
        PropType::Boolean => "boolean",
        PropType::Number => "number",
        PropType::String => "string",
        PropType::Unknown => "unknown",
    };
    (t, name.into())
}

fn infer(expr: &Expression, locals: &Locals, source: &str, depth: u8) -> (PropType, String) {
    if depth > MAX_DEPTH {
        return named(PropType::Any);
    }
    match expr {
        Expression::StringLiteral(_) | Expression::TemplateLiteral(_) => named(PropType::String),
        Expression::NumericLiteral(_) => named(PropType::Number),
        Expression::UnaryExpression(u) => match u.operator {
            UnaryOperator::UnaryNegation | UnaryOperator::UnaryPlus | UnaryOperator::BitwiseNot => {
                named(PropType::Number)
            }
            UnaryOperator::LogicalNot => named(PropType::Boolean),
            UnaryOperator::Typeof => named(PropType::String),
            _ => named(PropType::Any),
        },
        Expression::BooleanLiteral(_) => named(PropType::Boolean),
        Expression::NullLiteral(_) => (PropType::Unknown, "null".into()),
        // Single-file: without the lib, `Array` is missing and an array literal prints as `{}`.
        Expression::ArrayExpression(_) if !locals.resolving() => (PropType::Unknown, "{}".into()),
        Expression::ArrayExpression(_) => (PropType::Unknown, "any[]".into()),
        Expression::ObjectExpression(obj) => (
            PropType::Unknown,
            print_object_literal(obj, locals, source, depth),
        ),
        Expression::ParenthesizedExpression(p) => infer(&p.expression, locals, source, depth + 1),
        Expression::TSNonNullExpression(e) => infer(&e.expression, locals, source, depth + 1),
        Expression::TSSatisfiesExpression(e) => infer(&e.expression, locals, source, depth + 1),
        Expression::TSAsExpression(e) => {
            asserted(&e.type_annotation, &e.expression, locals, source, depth)
        }
        Expression::TSTypeAssertion(e) => {
            asserted(&e.type_annotation, &e.expression, locals, source, depth)
        }
        Expression::Identifier(id) => match Resolving::enter(locals, id.name.as_str()) {
            Some(_resolving) => identifier(id.name.as_str(), locals, source, depth),
            // A name that is already being resolved: a circular reference.
            None => named(PropType::Any),
        },
        Expression::StaticMemberExpression(m) => match &m.object {
            Expression::ThisExpression(_) => {
                this_field(m.property.name.as_str(), locals, source, depth)
            }
            Expression::Identifier(obj) => match member_value(
                obj.name.as_str(),
                m.property.name.as_str(),
                locals,
                source,
                depth,
            ) {
                Some(v) => v,
                None => named(PropType::Any),
            },
            _ => named(PropType::Any),
        },
        Expression::CallExpression(call) => match &call.callee {
            Expression::Identifier(f) => match locals.values.get(f.name.as_str()) {
                Some(LocalValue::Function(Some(ret))) => (
                    annotation_at(ret, locals, depth + 1),
                    text(ret.span(), source),
                ),
                Some(LocalValue::Const(init)) => match function_return(init) {
                    Some(ret) => (
                        annotation_at(ret, locals, depth + 1),
                        text(ret.span(), source),
                    ),
                    None => named(PropType::Any),
                },
                Some(_) => named(PropType::Any),
                None => match locals
                    .imported_value(f.name.as_str())
                    .and_then(|v| v.returns)
                {
                    Some(r) => r,
                    None => named(PropType::Any),
                },
            },
            Expression::StaticMemberExpression(m) => call_of_member(m, locals, source, depth),
            _ => named(PropType::Any),
        },
        // Build-accurate: `new X()` is an object, printed by its class (`Config`).
        Expression::NewExpression(n) if locals.resolving() => match &n.callee {
            Expression::Identifier(c) if !locals.decl_params.contains_key(c.name.as_str()) => {
                (PropType::Unknown, c.name.to_string())
            }
            _ => named(PropType::Unknown),
        },
        // Everything else depends on types the single-file program cannot see.
        _ => named(PropType::Any),
    }
}

/// The written return type of an arrow function or function expression.
pub fn function_return<'x, 'a>(e: &'x Expression<'a>) -> Option<&'x TSType<'a>> {
    match e {
        Expression::ArrowFunctionExpression(f) => {
            f.return_type.as_ref().map(|t| &t.type_annotation)
        }
        Expression::FunctionExpression(f) => f.return_type.as_ref().map(|t| &t.type_annotation),
        Expression::ParenthesizedExpression(p) => function_return(&p.expression),
        _ => None,
    }
}

/// The type of a value name in this module (or imported), with `MAX_DEPTH` carried on.
fn identifier(name: &str, locals: &Locals, source: &str, depth: u8) -> (PropType, String) {
    match locals.values.get(name) {
        Some(LocalValue::Const(init)) | Some(LocalValue::Let(Some(init))) => {
            infer(init, locals, source, depth + 1)
        }
        Some(LocalValue::Object | LocalValue::Function(_)) => named(PropType::Unknown),
        Some(LocalValue::Let(None)) => match locals.declared.get(name) {
            Some(t) => (annotation_at(t, locals, depth + 1), text(t.span(), source)),
            None => named(PropType::Any),
        },
        None => match locals.imported_value(name) {
            Some(v) if v.prop_type.is_some() => (v.prop_type.unwrap(), v.original),
            // Unresolved names, imports and `undefined` (widened to `any`).
            _ => named(PropType::Any),
        },
    }
}

/// The value names being resolved, per `Locals`, so that a cycle through them (`let x: typeof y;
/// const y = x;`) gives `any` the second time round, as TypeScript does after reporting it.
/// `MAX_DEPTH` alone would also end it, but a cycle that branches (`typeof y | typeof y | …`)
/// takes exponential time to get there.
struct Resolving;

thread_local! {
    static RESOLVING: std::cell::RefCell<Vec<(usize, String)>> = const { std::cell::RefCell::new(Vec::new()) };
}

impl Resolving {
    /// `None` when `name` is already being resolved in `locals`.
    fn enter(locals: &Locals, name: &str) -> Option<Resolving> {
        let key = std::ptr::from_ref(locals) as usize;
        RESOLVING.with_borrow_mut(|stack| {
            if stack.iter().any(|(k, n)| *k == key && n == name) {
                return None;
            }
            stack.push((key, name.to_owned()));
            Some(Resolving)
        })
    }
}

impl Drop for Resolving {
    fn drop(&mut self) {
        RESOLVING.with_borrow_mut(|stack| {
            stack.pop();
        });
    }
}

/// `this.field`: the field's written type, or the type of its initializer.
fn this_field(name: &str, locals: &Locals, source: &str, depth: u8) -> (PropType, String) {
    let class = locals.current_class.borrow().clone();
    let Some(ThisMember::Field {
        annotation,
        init,
        readonly,
        ..
    }) = class
        .as_deref()
        .and_then(|c| locals.members.get(c))
        .and_then(|m| m.get(name))
    else {
        return named(PropType::Any);
    };
    match (annotation, init) {
        (Some(t), _) => (annotation_at(t, locals, depth + 1), text(t.span(), source)),
        (None, Some(init)) => {
            let (t, printed) = infer(init, locals, source, depth + 1);
            // A `readonly` field keeps its literal type.
            if *readonly && let Some(lit) = literal_type_text(init, source) {
                (t, lit)
            } else {
                (t, printed)
            }
        }
        (None, None) => named(PropType::Any),
    }
}

/// How TypeScript prints the literal type of a literal expression.
fn literal_type_text(e: &Expression, source: &str) -> Option<String> {
    match e {
        Expression::StringLiteral(s) => Some(format!("\"{}\"", s.value)),
        Expression::NumericLiteral(_) | Expression::BooleanLiteral(_) => {
            Some(text(e.span(), source))
        }
        _ => None,
    }
}

/// `obj.method(…)`: the written return type of a method of an imported `const obj = new Class()`,
/// or of `this.method(…)`.
fn call_of_member(
    m: &oxc::ast::ast::StaticMemberExpression,
    locals: &Locals,
    source: &str,
    depth: u8,
) -> (PropType, String) {
    match &m.object {
        Expression::Identifier(obj) => locals
            .imported_value(obj.name.as_str())
            .and_then(|v| v.members.get(m.property.name.as_str()).cloned())
            .and_then(|v| v.returns)
            .unwrap_or_else(|| named(PropType::Any)),
        Expression::ThisExpression(_) => {
            let class = locals.current_class.borrow().clone();
            match class
                .as_deref()
                .and_then(|c| locals.members.get(c))
                .and_then(|members| members.get(m.property.name.as_str()))
            {
                Some(ThisMember::Method(Some(ret))) => (
                    annotation_at(ret, locals, depth + 1),
                    text(ret.span(), source),
                ),
                _ => named(PropType::Any),
            }
        }
        _ => named(PropType::Any),
    }
}

/// `OBJ.member` for a same-file `const OBJ = { … }` or an imported one.
fn member_value(
    obj: &str,
    member: &str,
    locals: &Locals,
    source: &str,
    depth: u8,
) -> Option<(PropType, String)> {
    if let Some(init) = locals.const_init(obj) {
        let (as_const, inner) = strip_as_const(init);
        let Expression::ObjectExpression(o) = inner else {
            return None;
        };
        let value = o.properties.iter().rev().find_map(|p| match p {
            ObjectPropertyKind::ObjectProperty(p)
                if crate::eval::property_key_name(&p.key).as_deref() == Some(member) =>
            {
                Some(&p.value)
            }
            _ => None,
        })?;
        let (t, printed) = infer(value, locals, source, depth + 1);
        let printed = if as_const && is_literal(value) {
            text(value.span(), source)
        } else {
            printed
        };
        return Some((t, printed));
    }
    let v = locals.imported_value(obj)?.members.get(member)?.clone();
    Some((v.prop_type?, v.original))
}

fn strip_as_const<'x, 'a>(e: &'x Expression<'a>) -> (bool, &'x Expression<'a>) {
    match e {
        Expression::TSAsExpression(a) => {
            let c = matches!(&a.type_annotation, TSType::TSTypeReference(r) if matches!(&r.type_name, TSTypeName::IdentifierReference(id) if id.name == "const"));
            let (c2, inner) = strip_as_const(&a.expression);
            (c || c2, inner)
        }
        Expression::TSSatisfiesExpression(s) => strip_as_const(&s.expression),
        Expression::ParenthesizedExpression(p) => strip_as_const(&p.expression),
        other => (false, other),
    }
}

fn is_literal(e: &Expression) -> bool {
    matches!(
        e,
        Expression::StringLiteral(_)
            | Expression::NumericLiteral(_)
            | Expression::BooleanLiteral(_)
    ) || matches!(e, Expression::UnaryExpression(u) if matches!(u.argument, Expression::NumericLiteral(_)))
}

fn asserted(
    ty: &TSType,
    expr: &Expression,
    locals: &Locals,
    source: &str,
    depth: u8,
) -> (PropType, String) {
    if matches!(ty, TSType::TSTypeReference(r) if matches!(&r.type_name, TSTypeName::IdentifierReference(id) if id.name == "const"))
    {
        return if locals.resolving() {
            infer(expr, locals, source, depth + 1)
        } else {
            named(PropType::Any)
        };
    }
    (
        annotation_at(ty, locals, depth + 1),
        text(ty.span(), source),
    )
}

/// How TypeScript prints the widened type of an object literal: `{ a: number; b: string; }`.
fn print_object_literal(
    obj: &oxc::ast::ast::ObjectExpression,
    locals: &Locals,
    source: &str,
    depth: u8,
) -> String {
    if obj.properties.is_empty() {
        return "{}".into();
    }
    let mut parts = Vec::new();
    for prop in &obj.properties {
        let ObjectPropertyKind::ObjectProperty(p) = prop else {
            return text(obj.span, source);
        };
        let Some(key) = crate::eval::property_key_name(&p.key) else {
            return text(obj.span, source);
        };
        let (_, ty) = infer(&p.value, locals, source, depth + 1);
        parts.push(format!("{key}: {ty};"));
    }
    format!("{{ {} }}", parts.join(" "))
}

fn flags_of(ty: &TSType, locals: &Locals, depth: u8) -> Flags {
    if depth > MAX_DEPTH {
        return Flags::ANY;
    }
    match ty {
        TSType::TSAnyKeyword(_) => Flags::ANY,
        TSType::TSStringKeyword(_) | TSType::TSTemplateLiteralType(_) => Flags::STRING,
        TSType::TSNumberKeyword(_) => Flags::NUMBER,
        TSType::TSBooleanKeyword(_) => Flags::BOOLEAN,
        TSType::TSLiteralType(lit) => match &lit.literal {
            TSLiteral::StringLiteral(_) | TSLiteral::TemplateLiteral(_) => Flags::STRING,
            TSLiteral::NumericLiteral(_) => Flags::NUMBER,
            TSLiteral::UnaryExpression(u)
                if matches!(u.argument, Expression::NumericLiteral(_)) =>
            {
                Flags::NUMBER
            }
            TSLiteral::BooleanLiteral(_) => Flags::BOOLEAN,
            _ => Flags::NONE,
        },
        TSType::TSUnionType(union) => {
            let mut f = Flags::NONE;
            for member in &union.types {
                f.merge(flags_of(member, locals, depth + 1));
            }
            f
        }
        TSType::TSParenthesizedType(p) => flags_of(&p.type_annotation, locals, depth + 1),
        TSType::TSTypeReference(r) => reference_flags(r, locals, depth),
        TSType::TSTypeOperatorType(op) => match op.operator {
            TSTypeOperatorOperator::Keyof => keyof_flags(&op.type_annotation, locals, depth),
            _ => Flags::NONE,
        },
        TSType::TSTypeQuery(q) => match &q.expr_name {
            TSTypeQueryExprName::IdentifierReference(id) => match id.name.as_str() {
                "globalThis" => Flags::NONE,
                name => match locals.values.get(name) {
                    Some(LocalValue::Const(init)) | Some(LocalValue::Let(Some(init))) => {
                        match Resolving::enter(locals, name) {
                            Some(_resolving) => {
                                Flags::from_prop_type(infer(init, locals, "", depth + 1).0)
                            }
                            None => Flags::ANY,
                        }
                    }
                    Some(LocalValue::Object | LocalValue::Function(_)) => Flags::NONE,
                    _ => match locals.imported_value(name).and_then(|v| v.prop_type) {
                        Some(t) => Flags::from_prop_type(t),
                        None => Flags::ANY,
                    },
                },
            },
            _ => Flags::ANY,
        },
        // Types the checker could only answer with full resolution: in the single-file
        // program they come out as `any`.
        TSType::TSIndexedAccessType(_)
        | TSType::TSConditionalType(_)
        | TSType::TSImportType(_)
        | TSType::TSMappedType(_)
        | TSType::TSInferType(_) => {
            if locals.resolving() {
                Flags::NONE
            } else {
                Flags::ANY
            }
        }
        // Object-like or non-primitive types (arrays, tuples, functions, literals,
        // intersections, null, undefined, void, never, unknown, symbol, bigint, object).
        _ => Flags::NONE,
    }
}

/// `keyof T`: the kinds of T's member names. Unresolved `T` is `any`, and `keyof any` is
/// `string | number | symbol`, which is `any` again.
fn keyof_flags(ty: &TSType, locals: &Locals, depth: u8) -> Flags {
    match ty {
        TSType::TSTypeLiteral(lit) => signature_flags(&lit.members),
        TSType::TSTypeReference(r) => match &r.type_name {
            TSTypeName::IdentifierReference(id) => {
                keyof_identifier(id.name.as_str(), locals, depth)
            }
            _ => Flags::ANY,
        },
        // `keyof typeof OBJ` for a `const OBJ = { … }`: its keys.
        TSType::TSTypeQuery(q) => match &q.expr_name {
            TSTypeQueryExprName::IdentifierReference(id) => {
                match locals.const_init(id.name.as_str()) {
                    Some(init) => match strip_as_const(init).1 {
                        Expression::ObjectExpression(obj) => {
                            let mut f = Flags::NONE;
                            for p in &obj.properties {
                                match p {
                                    ObjectPropertyKind::ObjectProperty(p) => match &p.key {
                                        PropertyKey::NumericLiteral(_) => f.number = true,
                                        PropertyKey::StaticIdentifier(_)
                                        | PropertyKey::StringLiteral(_) => f.string = true,
                                        _ => f.any = true,
                                    },
                                    ObjectPropertyKind::SpreadProperty(_) => f.any = true,
                                }
                            }
                            f
                        }
                        _ => Flags::ANY,
                    },
                    None => match locals.imported_value(id.name.as_str()) {
                        Some(v) if !v.members.is_empty() => Flags::STRING,
                        _ => Flags::ANY,
                    },
                }
            }
            _ => Flags::ANY,
        },
        _ => Flags::ANY,
    }
}

fn keyof_identifier(name: &str, locals: &Locals, depth: u8) -> Flags {
    if depth > MAX_DEPTH {
        return Flags::ANY;
    }
    match locals.types.get(name) {
        Some(LocalType::Interface(members)) => signature_flags(members),
        Some(LocalType::Class(members)) => {
            if members.is_empty() {
                Flags::NONE
            } else {
                Flags::STRING
            }
        }
        Some(LocalType::Alias(inner)) => keyof_flags(inner, locals, depth + 1),
        Some(LocalType::Enum(_)) => Flags::NONE,
        None => match locals.imported_type(name) {
            Some(t) => t.keyof,
            None => Flags::ANY,
        },
    }
}

fn signature_flags(members: &[TSSignature]) -> Flags {
    let mut f = Flags::NONE;
    for m in members {
        let key = match m {
            TSSignature::TSPropertySignature(p) => Some(&p.key),
            TSSignature::TSMethodSignature(p) => Some(&p.key),
            _ => None,
        };
        match key {
            Some(PropertyKey::NumericLiteral(_)) => f.number = true,
            Some(PropertyKey::StaticIdentifier(_) | PropertyKey::StringLiteral(_)) => {
                f.string = true
            }
            _ => f.any = true,
        }
    }
    f
}

fn reference_flags(r: &TSTypeReference, locals: &Locals, depth: u8) -> Flags {
    match &r.type_name {
        TSTypeName::IdentifierReference(id) => {
            let args = r.type_arguments.as_ref().map_or(&[][..], |a| &a.params[..]);
            identifier_flags(id.name.as_str(), args, locals, depth)
        }
        // `Mode.Default`: a member of a local or imported enum has that enum's kind.
        TSTypeName::QualifiedName(q) => match &q.left {
            TSTypeName::IdentifierReference(id) => match locals.types.get(id.name.as_str()) {
                Some(LocalType::Enum(decl)) => enum_flags(decl),
                Some(_) if locals.resolving() => Flags::NONE,
                Some(_) => Flags::ANY,
                None => match locals.imported_type(id.name.as_str()) {
                    Some(t) => t.flags,
                    None if locals.resolving()
                        && !locals.is_unresolved_import(id.name.as_str()) =>
                    {
                        Flags::NONE
                    }
                    None => Flags::ANY,
                },
            },
            _ => Flags::ANY,
        },
        TSTypeName::ThisExpression(_) => Flags::NONE,
    }
}

fn identifier_flags(name: &str, args: &[TSType], locals: &Locals, depth: u8) -> Flags {
    if depth > MAX_DEPTH {
        return Flags::ANY;
    }
    let first_arg = args.first();
    // A type parameter of the generic alias being evaluated stands for its type argument.
    if let Some((_, f)) = locals
        .bindings
        .borrow()
        .iter()
        .rev()
        .find(|(n, _)| n == name)
    {
        return *f;
    }
    match locals.types.get(name) {
        Some(LocalType::Alias(ty)) => return alias_flags(name, ty, args, locals, depth),
        Some(LocalType::Enum(decl)) => return enum_flags(decl),
        Some(LocalType::Interface(_) | LocalType::Class(_)) => return Flags::NONE,
        None => {}
    }
    if let Some(t) = locals.imported_type(name) {
        return t.flags;
    }
    if !locals.resolving() || locals.is_unresolved_import(name) {
        // Single-file program, or an import we cannot follow (a package): `any`.
        return Flags::ANY;
    }
    // Build-accurate: a lib type.
    match name {
        "Uppercase" | "Lowercase" | "Capitalize" | "Uncapitalize" => Flags::STRING,
        "PropertyKey" => Flags {
            string: true,
            number: true,
            ..Flags::NONE
        },
        "NonNullable" | "Readonly" | "NoInfer" => {
            first_arg.map_or(Flags::NONE, |t| flags_of(t, locals, depth + 1))
        }
        "String" => Flags::STRING,
        "Number" => Flags::NUMBER,
        "Boolean" => Flags::BOOLEAN,
        _ => Flags::NONE,
    }
}

/// A (possibly generic) type alias applied to `args`: its body with each type parameter bound
/// to the flags of its argument, or of its default when the argument is omitted.
fn alias_flags(name: &str, body: &TSType, args: &[TSType], locals: &Locals, depth: u8) -> Flags {
    let Some(params) = locals.alias_params.get(name) else {
        return flags_of(body, locals, depth + 1);
    };
    let defaults = locals.alias_defaults.get(name);
    // Arguments are evaluated in the caller's scope, before the alias's parameters are bound.
    let mut bound: Vec<(String, Flags)> = Vec::new();
    for (i, param) in params.iter().enumerate() {
        let flags = match args.get(i) {
            Some(arg) => flags_of(arg, locals, depth + 1),
            None => {
                let default = defaults.and_then(|d| d.get(i).copied().flatten());
                match default {
                    Some(d) => {
                        let n = locals.bindings.borrow().len();
                        locals.bindings.borrow_mut().extend(bound.iter().cloned());
                        let f = flags_of(d, locals, depth + 1);
                        locals.bindings.borrow_mut().truncate(n);
                        f
                    }
                    None => Flags::ANY,
                }
            }
        };
        bound.push(((*param).to_owned(), flags));
    }
    let n = locals.bindings.borrow().len();
    locals.bindings.borrow_mut().extend(bound);
    let f = flags_of(body, locals, depth + 1);
    locals.bindings.borrow_mut().truncate(n);
    f
}

fn enum_flags(decl: &TSEnumDeclaration) -> Flags {
    let mut f = Flags::NONE;
    for member in &decl.body.members {
        match &member.initializer {
            Some(Expression::StringLiteral(_) | Expression::TemplateLiteral(_)) => f.string = true,
            _ => f.number = true,
        }
    }
    if decl.body.members.is_empty() {
        f.number = true;
    }
    f
}

/// The text of `span`, or nothing when `source` is the empty string that `flags_of` passes
/// because it needs only the type.
fn text(span: Span, source: &str) -> String {
    source
        .get(span.start as usize..span.end as usize)
        .unwrap_or_default()
        .to_owned()
}
