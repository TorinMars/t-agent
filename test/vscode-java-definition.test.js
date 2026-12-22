// "Go to Definition" of the built-in VS Code extension (plugins/vscode/t-agent-vscode/java/): the parser and the resolver over small invented
// sources. `@@` is the cursor, `[[key:name]]` a place (test-support/java-definition.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createJavaWorkspace, JAVA } = require('../test-support/java-definition');
const { parse } = require(path.join(JAVA, 'parse.js'));
const { isIndexed, createPathIndex } = require(path.join(JAVA, 'index.js'));

const dir = 'src/main/java/com/sample/app';
const file = name => `${dir}/${name}.java`;

async function expect(files, ...keys) {
  const workspace = createJavaWorkspace(files);
  try { assert.deepEqual(await workspace.targets(), keys.sort()); } finally { workspace.cleanup(); }
}
// One class per file, all in package com.sample.app.
const sources = entries => Object.fromEntries(Object.entries(entries).map(([name, body]) => [file(name), `package com.sample.app;\n${body}`]));
const check = (title, entries, ...keys) => test(title, () => expect(sources(entries), ...keys));

// ---------- unqualified calls ----------
check('a method of the same class', { A: 'class A { void [[1:run]]() {} void go() { r@@un(); } }' }, '1');
check('the cursor at the end of the name', { A: 'class A { void [[1:run]]() {} void go() { run@@(); } }' }, '1');
check('an inherited method', { A: 'class A extends B { void go() { he@@lp(); } }', B: 'class B { void [[1:help]]() {} }' }, '1');
check('an overridden method: only the nearest', { A: 'class A extends B { void [[1:help]]() {} void go() { he@@lp(); } }', B: 'class B { void [[2:help]]() {} }' }, '1');
check('a default method of an interface of a superclass', { A: 'class A extends B { void go() { pi@@ng(); } }', B: 'class B implements C {}', C: 'interface C { default void [[1:ping]]() {} }' }, '1');
check('a method of the outer class from an inner class', { A: 'class A { void [[1:out]]() {} class In { void go() { o@@ut(); } } }' }, '1');
check('a method of the outer class from an anonymous class', { A: 'class A { void [[1:out]]() {} void go() { new Thread() { public void run() { o@@ut(); } }; } }' }, '1');
check('a method of the anonymous class itself', { A: 'class A { void go() { new B() { void [[1:in]]() {} void x() { i@@n(); } }; } }', B: 'class B {}' }, '1');
check('a method of a local class', { A: 'class A { void go() { class L { void [[1:hi]]() {} } new L().h@@i(); } }' }, '1');
check('a single static import', { A: 'import static com.sample.app.B.make;\nclass A { void go() { ma@@ke(); } }', B: 'class B { static void [[1:make]]() {} }' }, '1');
check('a wildcard static import', { A: 'import static com.sample.app.B.*;\nclass A { void go() { ma@@ke(); } }', B: 'class B { static void [[1:make]]() {} }' }, '1');
check('a statically imported field', { A: 'import static com.sample.app.B.LIMIT;\nclass A { int go() { return LIM@@IT; } }', B: 'class B { static int [[1:LIMIT]] = 1; }' }, '1');

// ---------- receivers ----------
const SERVICE = 'class Service { void [[1:send]](String s) {} static Service [[2:create]]() { return null; } Service next() { return this; } int [[4:size]]; }';
const on = body => ({ A: `class A { Service [[f:field]]; void go(Service param) { ${body} } }`, Service: SERVICE });
check('this.method', { A: 'class A { void [[1:x]]() {} void go() { this.x@@(); } }' }, '1');
check('super.method', { A: 'class A extends B { void x() {} void go() { super.x@@(); } }', B: 'class B { void [[1:x]]() {} }' }, '1');
check('Type.method', on('Service.cre@@ate();'), '2');
check('Outer.Inner.method', { A: 'class A { void go() { O.In.ru@@n(); } }', O: 'class O { static class In { static void [[1:run]]() {} } }' }, '1');
check('a parameter', on('param.se@@nd("a");'), '1');
check('a local variable', on('Service s = null; s.se@@nd("a");'), '1');
check('a field', on('field.se@@nd("a");'), '1');
check('this.field', on('this.field.se@@nd("a");'), '1');
check('var with new', on('var s = new Service(); s.se@@nd("a");'), '1');
check('var with a call', on('var s = Service.create(); s.se@@nd("a");'), '1');
check('var from var from a chain', on('var s = field.next(); var t = s.next(); t.se@@nd("a");'), '1');
check('a for variable', on('for (Service s = field; ; ) s.se@@nd("a");'), '1');
check('a for-each variable', on('Service[] all = null; for (Service s : all) s.se@@nd("a");'), '1');
check('var in for-each over an array', on('Service[] all = null; for (var s : all) s.se@@nd("a");'), '1');
check('var in for-each over a list of the workspace type', on('java.util.List<Service> all = null; for (var s : all) s.se@@nd("a");'), '1');
check('a try resource', on('try (Service s = field) { s.se@@nd("a"); }'), '1');
check('a catch parameter', { A: 'class A { void go() { try { } catch (Failure e) { e.co@@de(); } } }', Failure: 'class Failure extends Exception { int [[1:code]]() { return 0; } }' }, '1');
check('a pattern variable', on('Object o = null; if (o instanceof Service s) s.se@@nd("a");'), '1');
check('a pattern variable after a guard', on('Object o = null; if (!(o instanceof Service s)) return; s.se@@nd("a");'), '1');
check('a typed lambda parameter', on('Object r = (Service s) -> s.se@@nd("a");'), '1');
check('a var lambda parameter has no type', on('Object r = (var s) -> s.se@@nd("a");'));
check('an untyped lambda parameter has no type', on('Object r = s -> s.se@@nd("a");'));
check('a cast', on('((Service) null).se@@nd("a");'), '1');
check('a conditional', on('(true ? field : param).se@@nd("a");'), '1');
check('an array element', on('Service[] all = null; all[0].se@@nd("a");'), '1');
check('an inherited field', { A: 'class A extends B { void go() { dep.se@@nd("a"); } }', B: 'class B { protected Service dep; }', Service: SERVICE }, '1');
check('an enum constant', { A: 'class A { void go() { Color.RED.pa@@int(); } }', Color: 'enum Color { RED, GREEN; void [[1:paint]]() {} }' }, '1');
check('the enum constant itself', { A: 'class A { Object go() { return Color.GR@@EEN; } }', Color: 'enum Color { RED, [[1:GREEN]] }' }, '1');
check('an enum constant in a case label', { A: 'class A { void go(Color c) { switch (c) { case GR@@EEN -> {} default -> {} } } }', Color: 'enum Color { RED, [[1:GREEN]] }' }, '1');
check('an enum values() chain', { A: 'class A { void go() { Color.valueOf("x").pa@@int(); } }', Color: 'enum Color { RED; void [[1:paint]]() {} }' }, '1');
check('a record component accessor', { A: 'class A { int go(Point p) { return p.x@@(); } }', Point: 'record Point(int [[1:x]], int y) {}' }, '1');
check('a declared record accessor wins', { A: 'class A { int go(Point p) { return p.x@@(); } }', Point: 'record Point(int x) { public int [[1:x]]() { return x; } }' }, '1');
check('a record pattern binding', { A: 'class A { void go(Object o) { if (o instanceof Box(Service s)) s.se@@nd(""); } }', Box: 'record Box(Service s) {}', Service: SERVICE }, '1');
check('a switch type pattern', { A: 'class A { void go(Object o) { switch (o) { case Service s when s != null -> s.se@@nd(""); default -> {} } } }', Service: SERVICE }, '1');

// ---------- chains and generics ----------
check('a chain through return types', { A: 'class A { void go(B b) { b.c().d().e@@nd(); } }', B: 'class B { C c() { return null; } }', C: 'class C { D d() { return null; } }', D: 'class D { void [[1:end]]() {} }' }, '1');
check('new Foo().bar()', { A: 'class A { void go() { new B().ba@@r(); } }', B: 'class B { void [[1:bar]]() {} }' }, '1');
check('a generic return type', { A: 'class A { void go(Holder<Item> h) { h.get().us@@e(); } }', Holder: 'class Holder<T> { T get() { return null; } }', Item: 'class Item { void [[1:use]]() {} }' }, '1');
check('generics through a superclass', { A: 'class A { void go(ItemHolder h) { h.get().us@@e(); } }', ItemHolder: 'class ItemHolder extends Holder<Item> {}', Holder: 'class Holder<T> { T get() { return null; } }', Item: 'class Item { void [[1:use]]() {} }' }, '1');
check('a generic field of a generic class', { A: 'class A { void go(Pair<String, Item> p) { p.right.us@@e(); } }', Pair: 'class Pair<L, R> { L left; R right; }', Item: 'class Item { void [[1:use]]() {} }' }, '1');
check('a bounded type variable', { A: 'class A<T extends Item> { void go(T t) { t.us@@e(); } }', Item: 'class Item { void [[1:use]]() {} }' }, '1');
check('a generic method with a class argument', { A: 'class A { <T> T make(Class<T> type) { return null; } void go() { make(Item.class).us@@e(); } }', Item: 'class Item { void [[1:use]]() {} }' }, '1');
check('a generic static method with a value', { A: 'class A { static <T> T id(T t) { return t; } void go(Item i) { id(i).us@@e(); } }', Item: 'class Item { void [[1:use]]() {} }' }, '1');
check('an explicit type argument', { A: 'class A { static <T> T any() { return null; } void go() { A.<Item>any().us@@e(); } }', Item: 'class Item { void [[1:use]]() {} }' }, '1');

// ---------- method references and constructors ----------
check('Type::method', { A: 'class A { Object r = B::ru@@n; }', B: 'class B { static void [[1:run]]() {} static void [[2:run]](int a) {} }' }, '1', '2');
check('this::method', { A: 'class A { void [[1:x]]() {} Object go() { return this::x@@; } }' }, '1');
check('variable::method', { A: 'class A { Object go(B b) { return b::ru@@n; } }', B: 'class B { void [[1:run]]() {} }' }, '1');
check('a constructor', { A: 'class A { Object o = new B@@(1); }', B: 'class B { [[1:B]](int a) {} [[2:B]](int a, int b) {} }' }, '1');
check('a class without a constructor', { A: 'class A { Object o = new B@@(); }', B: 'class [[1:B]] {}' }, '1');
check('this(...)', { A: 'class A { [[1:A]](int a) {} A() { th@@is(1); } }' }, '1');
check('super(...)', { A: 'class A extends B { A() { su@@per(1); } }', B: 'class B { [[1:B]](int a) {} }' }, '1');
check('Type::new', { A: 'class A { Object r = B::ne@@w; }', B: 'class B { [[1:B]]() {} }' }, '1');
check('new Outer.Inner', { A: 'class A { Object o = new O.In@@ner(); }', O: 'class O { static class [[1:Inner]] {} }' }, '1');
check('the inner creation of an instance', { A: 'class A { Object go(O o) { return o.new In@@ner(); } }', O: 'class O { class [[1:Inner]] {} }' }, '1');

// ---------- types, fields, locals, declarations ----------
check('a type in the same file', { A: 'class A { He@@lper h; } class [[1:Helper]] {}' }, '1');
check('a type in the same package', { A: 'class A { B@@ b; }', B: 'class [[1:B]] {}' }, '1');
test('a single import, a wildcard import and a qualified name', async () => {
  const other = { 'lib/src/main/java/com/sample/other/Tool.java': 'package com.sample.other; public class [[1:Tool]] { public static class [[2:Part]] {} }' };
  const app = body => ({ ...other, [file('A')]: `package com.sample.app;\n${body}` });
  await expect(app('import com.sample.other.Tool; class A { To@@ol t; }'), '1');
  await expect(app('import com.sample.other.*; class A { To@@ol t; }'), '1');
  await expect(app('class A { com.sample.other.To@@ol t; }'), '1');
  await expect(app('class A { Object o = com.sample.other.To@@ol.make(); }'), '1');
  await expect(app('import com.sample.other.To@@ol; class A {}'), '1');
  await expect(app('import com.sample.other.Tool.Part; class A { Pa@@rt p; }'), '2');
  await expect(app('import com.sample.other.Tool; class A { Tool.Pa@@rt p; }'), '2');
});
check('an import of a static member', { A: 'import static com.sample.app.B.ma@@ke;\nclass A {}', B: 'class B { static void [[1:make]]() {} }' }, '1');
check('types that are not in the workspace give nothing', { A: 'class A { Str@@ing s; }' });
check('a type in an annotation', { A: '@Ma@@rk class A {}', Mark: '@interface [[1:Mark]] {}' }, '1');
check('a type in extends', { A: 'class A extends Ba@@se {}', Base: 'class [[1:Base]] {}' }, '1');
check('a type parameter', { A: 'class A<[[1:T]]> { T@@ t; }' }, '1');
check('a field use', { A: 'class A { int [[1:count]]; int go() { return cou@@nt; } }' }, '1');
check('a field through an object', { A: 'class A { int go(B b) { return b.va@@l; } }', B: 'class B { int [[1:val]]; }' }, '1');
check('a local variable use', { A: 'class A { void go() { int [[1:n]] = 0; n@@++; } }' }, '1');
check('a local shadows a field', { A: 'class A { int n; void go() { int [[1:n]] = 0; n@@++; } }' }, '1');
check('a local of a closed block is not visible', { A: 'class A { int [[1:n]]; void go() { { int n = 0; } n@@++; } }' }, '1');
check('a field of an anonymous class shadows an outer local', { A: 'class A { void go() { int n = 0; new B() { int [[1:n]]; void x() { n@@++; } }; } }', B: 'class B {}' }, '1');
check('a method declaration gives itself', { A: 'class A { void [[1:ru@@n]]() {} }' }, '1');
check('a class declaration gives itself', { A: 'class [[1:A@@]] {}' }, '1');
check('a local declaration gives itself', { A: 'class A { void go() { int [[1:n@@]] = 0; } }' }, '1');

// ---------- what is not known gives nothing ----------
check('a method on a library type gives nothing, also when the workspace has that name', { A: 'class A { void go(String s) { s.sen@@d(); } }', Service: SERVICE });
check('an unknown receiver gives nothing', { A: 'class A { void go() { foo.bar().sen@@d("a"); } }', Service: SERVICE });
check('a method that is nowhere gives nothing', { A: 'class A { void go() { miss@@ing(); } }' });
check('a method a library superclass may overload gives nothing', { A: 'class A extends Thread { void stop(int a) {} void go() { st@@op(); } }' });
check('the cursor on a keyword or in a string gives nothing', { A: 'class A { String s = "ru@@n"; void run() {} }' });
check('the cursor in a comment gives nothing', { A: 'class A { void run() {} /* ru@@n */ }' });

// ---------- overloads ----------
const OVER = `class B {
  void [[0:f]]() {}
  void [[1:f]](int a) {}
  void [[2:f]](String a) {}
  void [[3:f]](int a, int b) {}
  void [[v:g]](String format, Object... args) {}
  void [[s:h]](Shape s) {}
  void [[c:h]](Circle c) {}
}`;
const over = body => ({ A: `class A { void go(B b, Circle circle, Square square) { ${body}; } }`, B: OVER, Shape: 'class Shape {}', Circle: 'class Circle extends Shape {}', Square: 'class Square extends Shape {}' });
check('overloads by count', over('b.f@@(1, 2)'), '3');
check('overloads by count zero', over('b.f@@()'), '0');
check('overloads by a literal type', over('b.f@@("x")'), '2');
check('overloads by a number', over('b.f@@(5)'), '1');
check('overloads with an unknown argument give all of them', over('b.f@@(unknown())'), '1', '2');
check('a wrong count while typing gives all of them', over('b.f@@(1, 2, 3)'), '0', '1', '2', '3');
check('varargs', over('b.g@@("%s %s", 1, 2)'), 'v');
check('the exact class wins', over('b.h@@(circle)'), 'c');
check('a subclass takes the general one', over('b.h@@(square)'), 's');

// ---------- Lombok ----------
const BEAN = `import lombok.*;
@[[data:Data]] @[[builder:Builder]] @[[slf:Slf4j]]
class Bean { private String [[name:name]]; private boolean [[active:active]]; private Item [[item:item]]; @Singular private java.util.List<String> [[tags:tags]]; }`;
const bean = body => ({ A: `class A { void go(Bean bean) { ${body}; } }`, Bean: BEAN, Item: 'class Item { void [[use:use]]() {} }' });
check('a Lombok getter', bean('bean.getNa@@me()'), 'name');
check('a Lombok boolean getter', bean('bean.isAct@@ive()'), 'active');
check('a Lombok setter', bean('bean.setNa@@me("x")'), 'name');
check('a chain through a Lombok getter', bean('bean.getItem().us@@e()'), 'use');
check('a Lombok builder()', bean('Bean.buil@@der()'), 'builder');
check('a Lombok builder method', bean('Bean.builder().na@@me("x")'), 'name');
check('a @Singular builder method', bean('Bean.builder().name("x").ta@@g("y")'), 'tags');
check('a Lombok build()', bean('Bean.builder().name("x").bui@@ld()'), 'builder');
check('the built value', bean('Bean.builder().build().getNa@@me()'), 'name');
check('the Lombok log field', { A: '@[[1:Slf4j]] class A { void go() { lo@@g.info("x"); } }' }, '1');
check('a method of the Lombok log gives nothing', { A: '@Slf4j class A { void go() { log.in@@fo("x"); } }' });
check('Lombok @With and field getter', { A: 'class A { void go(B b) { b.withX(1).getX@@(); } }', B: 'class B { @With @Getter int [[1:x]]; }' }, '1');
check('a declared getter wins over Lombok', { A: 'class A { void go(B b) { b.getX@@(); } }', B: '@Data class B { int x; int [[1:getX]]() { return x; } }' }, '1');
check('no Lombok annotation, no getter', { A: 'class A { void go(B b) { b.getX@@(); } }', B: 'class B { int x; }' });

// ---------- several copies ----------
test('several copies of a class: the one that shares the longest path with the current file', async () => {
  const copy = key => `package com.sample.shared; public class [[${key}:Util]] { public static void [[${key}m:go]]() {} }`;
  const files = {
    'repo-one/mod/src/main/java/com/sample/shared/Util.java': copy('one'),
    'repo-two/mod/src/main/java/com/sample/shared/Util.java': copy('two'),
    'repo-two/other/src/main/java/com/sample/shared/Util.java': copy('other'),
    'repo-two/mod/src/main/java/com/sample/app/A.java': 'package com.sample.app; import com.sample.shared.Util; class A { void f() { Util.g@@o(); } }',
  };
  await expect(files, 'twom');
});
test('equally close copies are all given for a type', async () => {
  const copy = key => `package com.sample.shared; public class [[${key}:Util]] {}`;
  await expect({
    'repo-one/src/main/java/com/sample/shared/Util.java': copy('one'),
    'repo-two/src/main/java/com/sample/shared/Util.java': copy('two'),
    'repo-zed/src/main/java/com/sample/app/A.java': 'package com.sample.app; import com.sample.shared.Util; class A { Ut@@il u; }',
  }, 'one', 'two');
});
test('a file whose package does not match is not taken', async () => {
  await expect({
    'x/com/sample/shared/Util.java': 'package org.elsewhere; public class Util {}',
    [file('A')]: 'package com.sample.app; import com.sample.shared.Util; class A { Ut@@il u; }',
  });
});
test('a generated source of the project is found', async () => {
  await expect({
    'target/generated-sources/protobuf/java/com/sample/gen/Message.java': 'package com.sample.gen; public class [[1:Message]] {}',
    'target/classes/com/sample/gen/Other.java': 'package com.sample.gen; public class Other {}',
    [file('A')]: 'package com.sample.app; import com.sample.gen.Mess@@age; class A {}',
  }, '1');
});

// ---------- tolerance ----------
test('broken code while typing still resolves what is before and after', async () => {
  const B = 'class B { void [[1:run]]() {} }';
  const broken = [
    'class A { void go(B b) { b. \n int x = 0; b.ru@@n(); } }',
    'class A { void go(B b) { if (x > \n b.ru@@n(); } }',
    'class A { void go(B b) { String s = "open\n b.ru@@n(); } }',
    'class A { void go(B b) { foo(1, ; b.ru@@n(); } }',
    'class A { void go(B b) { b.ru@@n(',
    'class A { void go(B b) { b.ru@@n(); \n public void next() {} }',
    'class A { int ; void ( ; void go(B b) { b.ru@@n(); } }',
    'class A { void go(B b) { new ; x = [ ; b.ru@@n(); } } }}}',
  ];
  for (const source of broken) await expect(sources({ A: source, B }), '1');
});
test('the parser ends on any input', () => {
  const pieces = ['class', 'A', '{', '}', '(', ')', '<', '>', ';', '.', ',', '=', '->', '::', '@', 'new', 'switch', 'case', 'if', 'for', '"', "'", '/*', '//', ' ', '\n', 'record', 'enum', '?', ':', '[', ']', '"""', '+', 'instanceof', 'try', 'catch'];
  let seed = 7;
  const random = () => { seed = (seed * 48271) % 2147483647; return seed; };
  const started = Date.now();
  for (let n = 0; n < 4000; n += 1) {
    let text = n % 2 ? 'class A { void f() { ' : '';
    for (let i = 0; i < 60; i += 1) text += pieces[random() % pieces.length] + (random() % 3 ? ' ' : '');
    assert.doesNotThrow(() => parse(text), text);
    assert.equal(parse(text).error, undefined, text);
  }
  for (const deep of ['('.repeat(20000), '{'.repeat(20000), 'a<'.repeat(20000), `class A { int x = ${'1 + '.repeat(20000)}1; }`, `class A { Object o = a${'.b()'.repeat(3000)}; }`, `class A { void f() { ${'if (a) '.repeat(5000)} } }`]) parse(deep);
  assert.ok(Date.now() - started < 30000);
});
test('the parser reads the constructs of the language', () => {
  const unit = parse(`package a.b;
import java.util.*;
import static a.b.C.d;
@Note(values = {1, 2}) public sealed class A<T extends Number & Comparable<T>> extends B<Map<String, List<int[]>>> implements I, J permits K {
  static { init(); }
  private final int[] one = {1, 2}, two[];
  String text = """
      a " quote and } brace""";
  char c = '}';
  A() {}
  <R> R map(java.util.function.Function<? super T, ? extends R> f, int... rest) throws Exception { return f.apply(null); }
  enum E { X(1) { void y() {} }, Z(2); E(int i) {} }
  record P(int x) { P { x++; } }
  interface N { void a(); default int b() { return 1; } }
  @interface Q { String value() default ""; }
  void body() {
    Runnable r = () -> {};
    outer: for (;;) { break outer; }
    int v = switch (x) { case 1, 2 -> 3; default -> { yield 4; } };
    synchronized (this) { assert v > 0 : "no"; }
    List<int[]> l = new ArrayList<>(); int s = v >>> 2; boolean g = a < b && c >= d;
  }
}`);
  assert.equal(unit.error, undefined);
  assert.equal(unit.package, 'a.b');
  assert.equal(unit.imports.length, 2);
  const A = unit.types[0];
  assert.deepEqual(A.members.map(m => `${m.kind} ${m.name}`), ['init ', 'field one', 'field two', 'field text', 'field c', 'ctor A', 'method map', 'type E', 'type P', 'type N', 'type Q', 'method body']);
  assert.deepEqual(A.typeParams.map(p => p.name), ['T']);
  const body = A.members[A.members.length - 1].body.body;
  assert.deepEqual(body.map(s => s.k), ['local', 'for', 'local', 'multi', 'local', 'local', 'local']);
});

// ---------- the path index ----------
test('which files are indexed', () => {
  for (const yes of ['A.java', 'm/src/main/java/a/A.java', 'm/src/main/java/com/x/build/A.java', 'm/src/test/java/com/x/out/A.java', 'm/target/generated-sources/x/A.java', 'build/generated/source/proto/A.java']) assert.equal(isIndexed(yes), true, yes);
  for (const no of ['A.class', 'm/target/classes/A.java', 'target/A.java', 'build/tmp/A.java', 'out/A.java', 'm/bin/A.java', 'node_modules/p/A.java', '.git/A.java', 'm/src/main/java/node_modules/A.java']) assert.equal(isIndexed(no), false, no);
});
test('the path index keeps several paths of one name and removes them', () => {
  const index = createPathIndex();
  index.add('/w/a/X.java');
  index.add('/w/b/X.java');
  index.add('/w/b/X.java');
  index.add('C:\\w\\c\\Y.java');
  assert.equal(index.size(), 3);
  assert.deepEqual(index.get('X'), ['/w/a/X.java', '/w/b/X.java']);
  assert.deepEqual(index.get('Y'), ['C:/w/c/Y.java']);
  index.remove('/w/a/X.java');
  index.remove('/w/zzz/X.java');
  assert.deepEqual(index.get('X'), ['/w/b/X.java']);
  index.remove('/w/b/X.java');
  assert.deepEqual(index.get('X'), []);
  assert.equal(index.size(), 1);
});
