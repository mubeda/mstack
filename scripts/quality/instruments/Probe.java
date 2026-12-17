import com.sun.source.tree.AnnotatedTypeTree;
import com.sun.source.tree.AnnotationTree;
import com.sun.source.tree.ArrayAccessTree;
import com.sun.source.tree.ArrayTypeTree;
import com.sun.source.tree.AssertTree;
import com.sun.source.tree.AssignmentTree;
import com.sun.source.tree.BinaryTree;
import com.sun.source.tree.BindingPatternTree;
import com.sun.source.tree.BlockTree;
import com.sun.source.tree.BreakTree;
import com.sun.source.tree.CaseTree;
import com.sun.source.tree.CatchTree;
import com.sun.source.tree.ClassTree;
import com.sun.source.tree.CompilationUnitTree;
import com.sun.source.tree.CompoundAssignmentTree;
import com.sun.source.tree.ConditionalExpressionTree;
import com.sun.source.tree.ConstantCaseLabelTree;
import com.sun.source.tree.ContinueTree;
import com.sun.source.tree.DeconstructionPatternTree;
import com.sun.source.tree.DefaultCaseLabelTree;
import com.sun.source.tree.DoWhileLoopTree;
import com.sun.source.tree.EmptyStatementTree;
import com.sun.source.tree.EnhancedForLoopTree;
import com.sun.source.tree.ErroneousTree;
import com.sun.source.tree.ExportsTree;
import com.sun.source.tree.ExpressionStatementTree;
import com.sun.source.tree.ForLoopTree;
import com.sun.source.tree.IdentifierTree;
import com.sun.source.tree.IfTree;
import com.sun.source.tree.ImportTree;
import com.sun.source.tree.InstanceOfTree;
import com.sun.source.tree.IntersectionTypeTree;
import com.sun.source.tree.LabeledStatementTree;
import com.sun.source.tree.LambdaExpressionTree;
import com.sun.source.tree.LiteralTree;
import com.sun.source.tree.MemberReferenceTree;
import com.sun.source.tree.MemberSelectTree;
import com.sun.source.tree.MethodInvocationTree;
import com.sun.source.tree.MethodTree;
import com.sun.source.tree.ModifiersTree;
import com.sun.source.tree.ModuleTree;
import com.sun.source.tree.NewArrayTree;
import com.sun.source.tree.NewClassTree;
import com.sun.source.tree.OpensTree;
import com.sun.source.tree.PackageTree;
import com.sun.source.tree.ParameterizedTypeTree;
import com.sun.source.tree.ParenthesizedTree;
import com.sun.source.tree.PatternCaseLabelTree;
import com.sun.source.tree.PrimitiveTypeTree;
import com.sun.source.tree.ProvidesTree;
import com.sun.source.tree.RequiresTree;
import com.sun.source.tree.ReturnTree;
import com.sun.source.tree.SwitchExpressionTree;
import com.sun.source.tree.SwitchTree;
import com.sun.source.tree.SynchronizedTree;
import com.sun.source.tree.ThrowTree;
import com.sun.source.tree.Tree;
import com.sun.source.tree.TryTree;
import com.sun.source.tree.TypeCastTree;
import com.sun.source.tree.TypeParameterTree;
import com.sun.source.tree.UnaryTree;
import com.sun.source.tree.UnionTypeTree;
import com.sun.source.tree.UsesTree;
import com.sun.source.tree.VariableTree;
import com.sun.source.tree.WhileLoopTree;
import com.sun.source.tree.WildcardTree;
import com.sun.source.tree.YieldTree;
import com.sun.source.util.JavacTask;
import com.sun.source.util.TreeScanner;

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.StringWriter;
import java.net.URI;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CharsetDecoder;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Deque;
import java.util.HashMap;
import java.util.HexFormat;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;

import javax.lang.model.element.Modifier;
import javax.lang.model.element.Name;
import javax.tools.Diagnostic;
import javax.tools.DiagnosticCollector;
import javax.tools.FileObject;
import javax.tools.ForwardingJavaFileManager;
import javax.tools.JavaCompiler;
import javax.tools.JavaFileManager;
import javax.tools.JavaFileObject;
import javax.tools.SimpleJavaFileObject;
import javax.tools.StandardJavaFileManager;
import javax.tools.StandardLocation;
import javax.tools.ToolProvider;

public final class Probe {
    private static final URI STUDY_URI = URI.create("string:///Study.java");
    private static final List<String> COMPILER_OPTIONS = List.of(
        "--release", "21",
        "-proc:none",
        "-XDrawDiagnostics",
        "-Xlint:all"
    );
    private static final HexFormat HEX = HexFormat.of();

    private static final Set<JavaFileManager.Location> BLOCKED_LOCATIONS = Set.of(
        StandardLocation.CLASS_PATH,
        StandardLocation.SOURCE_PATH,
        StandardLocation.ANNOTATION_PROCESSOR_PATH,
        StandardLocation.ANNOTATION_PROCESSOR_MODULE_PATH,
        StandardLocation.MODULE_PATH,
        StandardLocation.MODULE_SOURCE_PATH,
        StandardLocation.PATCH_MODULE_PATH,
        StandardLocation.UPGRADE_MODULE_PATH,
        StandardLocation.CLASS_OUTPUT,
        StandardLocation.SOURCE_OUTPUT,
        StandardLocation.NATIVE_HEADER_OUTPUT
    );

    private Probe() {}

    public static void main(String[] args) {
        if (args.length != 0) {
            System.err.println("Probe accepts no command-line arguments; provide base64-encoded UTF-8 sources on stdin.");
            System.exit(1);
        }
        JavaCompiler compiler = ToolProvider.getSystemJavaCompiler();
        if (compiler == null) {
            System.err.println("System Java compiler is unavailable.");
            System.exit(1);
        }
        try (BufferedReader reader = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8))) {
            String line;
            while ((line = reader.readLine()) != null) {
                String source = decodeUtf8Base64(line);
                String result = processSource(compiler, source);
                System.out.print(result);
                System.out.print('\n');
                System.out.flush();
            }
        } catch (Throwable t) {
            System.err.println("Probe internal fault: " + t.getClass().getName() + ": " + t.getMessage());
            System.exit(1);
        }
    }

    private static String decodeUtf8Base64(String line) throws CharacterCodingException {
        byte[] raw = Base64.getDecoder().decode(line);
        CharsetDecoder decoder = StandardCharsets.UTF_8.newDecoder()
            .onMalformedInput(CodingErrorAction.REPORT)
            .onUnmappableCharacter(CodingErrorAction.REPORT);
        return decoder.decode(ByteBuffer.wrap(raw)).toString();
    }

    private static String processSource(JavaCompiler compiler, String source) throws IOException {
        DiagnosticCollector<JavaFileObject> diagnostics = new DiagnosticCollector<>();
        StringWriter compilerOut = new StringWriter();
        InMemorySourceFile sourceFile = new InMemorySourceFile(source);

        try (StandardJavaFileManager standardFm =
                 compiler.getStandardFileManager(diagnostics, Locale.ROOT, StandardCharsets.UTF_8);
             JavaFileManager isolatedFm = new IsolatedFileManager(standardFm)) {

            JavaCompiler.CompilationTask rawTask = compiler.getTask(
                compilerOut,
                isolatedFm,
                diagnostics,
                COMPILER_OPTIONS,
                null,
                List.of(sourceFile)
            );
            if (!(rawTask instanceof JavacTask task)) {
                throw new IllegalStateException("CompilationTask is not a JavacTask");
            }

            Iterable<? extends CompilationUnitTree> parsed = task.parse();
            CompilationUnitTree unit = null;
            for (CompilationUnitTree cu : parsed) {
                if (unit != null) {
                    throw new IllegalStateException("Expected a single CompilationUnitTree");
                }
                unit = cu;
            }
            if (unit == null) {
                throw new IllegalStateException("Parser produced no CompilationUnitTree");
            }

            AstNormalizer normalizer = new AstNormalizer();
            NormalizedNode root = normalizer.normalize(unit);
            TreeSet<String> shingles = normalizer.shingles();

            task.analyze();

            if (compilerOut.getBuffer().length() != 0) {
                throw new IllegalStateException("Unexpected compiler output: " + compilerOut);
            }

            String diagField = formatDiagnostics(diagnostics.getDiagnostics());
            String hashField = root.hashHex;
            String shinglesField = String.join(",", shingles);
            return diagField + "\t" + hashField + "\t" + shinglesField;
        }
    }

    private static String formatDiagnostics(List<Diagnostic<? extends JavaFileObject>> diagnostics) {
        if (diagnostics.isEmpty()) {
            return "-";
        }
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < diagnostics.size(); i++) {
            if (i > 0) {
                sb.append(',');
            }
            Diagnostic<? extends JavaFileObject> d = diagnostics.get(i);
            Diagnostic.Kind kind = d.getKind();
            String code = d.getCode();
            if (kind == null || code == null || code.isEmpty()) {
                throw new IllegalStateException("Diagnostic missing kind or code");
            }
            for (int c = 0; c < code.length(); c++) {
                char ch = code.charAt(c);
                if (ch == ',' || ch == ':' || ch == '\t' || ch == '\n' || ch == '\r') {
                    throw new IllegalStateException("Diagnostic code contains delimiter character: " + code);
                }
            }
            sb.append(kind.name()).append(':').append(code).append(':').append(d.getPosition());
        }
        return sb.toString();
    }

    private static final class InMemorySourceFile extends SimpleJavaFileObject {
        private final String content;

        private InMemorySourceFile(String content) {
            super(STUDY_URI, Kind.SOURCE);
            this.content = content;
        }

        @Override
        public CharSequence getCharContent(boolean ignoreEncodingErrors) {
            return content;
        }
    }

    private static final class IsolatedFileManager extends ForwardingJavaFileManager<StandardJavaFileManager> {
        private IsolatedFileManager(StandardJavaFileManager delegate) throws IOException {
            super(delegate);
            for (StandardLocation loc : List.of(
                StandardLocation.CLASS_PATH,
                StandardLocation.SOURCE_PATH,
                StandardLocation.ANNOTATION_PROCESSOR_PATH,
                StandardLocation.MODULE_PATH
            )) {
                delegate.setLocation(loc, List.of());
            }
        }

        @Override
        public ClassLoader getClassLoader(Location location) {
            return null;
        }

        @Override
        public boolean hasLocation(Location location) {
            if (BLOCKED_LOCATIONS.contains(location)) {
                return false;
            }
            return super.hasLocation(location);
        }

        @Override
        public Iterable<JavaFileObject> list(
            Location location,
            String packageName,
            Set<JavaFileObject.Kind> kinds,
            boolean recurse
        ) throws IOException {
            if (BLOCKED_LOCATIONS.contains(location)) {
                return List.of();
            }
            return super.list(location, packageName, kinds, recurse);
        }

        @Override
        public JavaFileObject getJavaFileForInput(
            Location location,
            String className,
            JavaFileObject.Kind kind
        ) throws IOException {
            if (BLOCKED_LOCATIONS.contains(location)) {
                return null;
            }
            return super.getJavaFileForInput(location, className, kind);
        }

        @Override
        public FileObject getFileForInput(
            Location location,
            String packageName,
            String relativeName
        ) throws IOException {
            if (BLOCKED_LOCATIONS.contains(location)) {
                return null;
            }
            return super.getFileForInput(location, packageName, relativeName);
        }

        @Override
        public Location getLocationForModule(Location location, String moduleName) throws IOException {
            if (BLOCKED_LOCATIONS.contains(location)) {
                return null;
            }
            return super.getLocationForModule(location, moduleName);
        }

        @Override
        public Location getLocationForModule(Location location, JavaFileObject fo) throws IOException {
            if (BLOCKED_LOCATIONS.contains(location)) {
                return null;
            }
            return super.getLocationForModule(location, fo);
        }

        @Override
        public Iterable<Set<Location>> listLocationsForModules(Location location) throws IOException {
            if (BLOCKED_LOCATIONS.contains(location)) {
                return List.of();
            }
            return super.listLocationsForModules(location);
        }

        @Override
        public JavaFileObject getJavaFileForOutput(
            Location location,
            String className,
            JavaFileObject.Kind kind,
            FileObject sibling
        ) {
            throw new UnsupportedOperationException("Output generation is disabled");
        }

        @Override
        public FileObject getFileForOutput(
            Location location,
            String packageName,
            String relativeName,
            FileObject sibling
        ) {
            throw new UnsupportedOperationException("Output generation is disabled");
        }

        @Override
        public JavaFileObject getJavaFileForOutputForOriginatingFiles(
            Location location,
            String className,
            JavaFileObject.Kind kind,
            FileObject... originatingFiles
        ) {
            throw new UnsupportedOperationException("Output generation is disabled");
        }

        @Override
        public FileObject getFileForOutputForOriginatingFiles(
            Location location,
            String packageName,
            String relativeName,
            FileObject... originatingFiles
        ) {
            throw new UnsupportedOperationException("Output generation is disabled");
        }
    }

    private record NormalizedNode(byte[] digest, String hashHex, int nodeCount) {}

    private static final class Frame {
        boolean handled;
        final List<NormalizedNode> fallbackChildren = new ArrayList<>();
    }

    private sealed interface AttrValue {
        void writeTo(DataOutputStream out) throws IOException;
    }

    private record BoolAttr(boolean value) implements AttrValue {
        @Override
        public void writeTo(DataOutputStream out) throws IOException {
            out.writeByte(0x10);
            out.writeBoolean(value);
        }
    }

    private record StringAttr(String value) implements AttrValue {
        @Override
        public void writeTo(DataOutputStream out) throws IOException {
            out.writeByte(0x11);
            writeUtf8(out, value);
        }
    }

    private record StringListAttr(List<String> values) implements AttrValue {
        @Override
        public void writeTo(DataOutputStream out) throws IOException {
            out.writeByte(0x12);
            out.writeInt(values.size());
            for (String v : values) {
                writeUtf8(out, v);
            }
        }
    }

    private record NameAttr(byte tag, String special, int id) implements AttrValue {
        static final byte TAG_NULL = 0x20;
        static final byte TAG_EMPTY = 0x21;
        static final byte TAG_SPECIAL = 0x22;
        static final byte TAG_ID = 0x23;

        static NameAttr ofNull() {
            return new NameAttr(TAG_NULL, null, -1);
        }

        static NameAttr ofEmpty() {
            return new NameAttr(TAG_EMPTY, null, -1);
        }

        static NameAttr ofSpecial(String s) {
            return new NameAttr(TAG_SPECIAL, s, -1);
        }

        static NameAttr ofId(int id) {
            return new NameAttr(TAG_ID, null, id);
        }

        @Override
        public void writeTo(DataOutputStream out) throws IOException {
            out.writeByte(tag);
            if (tag == TAG_SPECIAL) {
                writeUtf8(out, special);
            } else if (tag == TAG_ID) {
                out.writeInt(id);
            }
        }
    }

    private record Attr(String key, AttrValue value) {}

    private static final class ChildSlot {
        static final byte KIND_NULL = 0x30;
        static final byte KIND_SINGLE = 0x31;
        static final byte KIND_LIST = 0x32;
        static final byte KIND_LIST_OF_LISTS = 0x33;

        final String role;
        final byte kind;
        final NormalizedNode single;
        final List<NormalizedNode> list;
        final List<List<NormalizedNode>> listOfLists;

        private ChildSlot(
            String role,
            byte kind,
            NormalizedNode single,
            List<NormalizedNode> list,
            List<List<NormalizedNode>> listOfLists
        ) {
            this.role = role;
            this.kind = kind;
            this.single = single;
            this.list = list;
            this.listOfLists = listOfLists;
        }

        static ChildSlot single(String role, NormalizedNode node) {
            if (node == null) {
                return new ChildSlot(role, KIND_NULL, null, null, null);
            }
            return new ChildSlot(role, KIND_SINGLE, node, null, null);
        }

        static ChildSlot list(String role, List<NormalizedNode> nodes) {
            if (nodes == null) {
                return new ChildSlot(role, KIND_NULL, null, null, null);
            }
            return new ChildSlot(role, KIND_LIST, null, nodes, null);
        }

        static ChildSlot listOfLists(String role, List<List<NormalizedNode>> lists) {
            if (lists == null) {
                return new ChildSlot(role, KIND_NULL, null, null, null);
            }
            return new ChildSlot(role, KIND_LIST_OF_LISTS, null, null, lists);
        }

        int childNodeCount() {
            return switch (kind) {
                case KIND_NULL -> 0;
                case KIND_SINGLE -> single.nodeCount;
                case KIND_LIST -> {
                    int total = 0;
                    for (NormalizedNode n : list) {
                        if (n != null) {
                            total += n.nodeCount;
                        }
                    }
                    yield total;
                }
                case KIND_LIST_OF_LISTS -> {
                    int total = 0;
                    for (List<NormalizedNode> inner : listOfLists) {
                        if (inner != null) {
                            for (NormalizedNode n : inner) {
                                if (n != null) {
                                    total += n.nodeCount;
                                }
                            }
                        }
                    }
                    yield total;
                }
                default -> throw new IllegalStateException("Unknown ChildSlot kind: " + kind);
            };
        }

        void writeTo(DataOutputStream out) throws IOException {
            writeUtf8(out, role);
            out.writeByte(kind);
            switch (kind) {
                case KIND_NULL -> {}
                case KIND_SINGLE -> out.write(single.digest);
                case KIND_LIST -> {
                    out.writeInt(list.size());
                    for (NormalizedNode n : list) {
                        if (n == null) {
                            out.writeByte(KIND_NULL);
                        } else {
                            out.writeByte(KIND_SINGLE);
                            out.write(n.digest);
                        }
                    }
                }
                case KIND_LIST_OF_LISTS -> {
                    out.writeInt(listOfLists.size());
                    for (List<NormalizedNode> inner : listOfLists) {
                        if (inner == null) {
                            out.writeByte(KIND_NULL);
                        } else {
                            out.writeByte(KIND_LIST);
                            out.writeInt(inner.size());
                            for (NormalizedNode n : inner) {
                                if (n == null) {
                                    out.writeByte(KIND_NULL);
                                } else {
                                    out.writeByte(KIND_SINGLE);
                                    out.write(n.digest);
                                }
                            }
                        }
                    }
                }
                default -> throw new IllegalStateException("Unknown ChildSlot kind: " + kind);
            }
        }
    }

    private static void writeUtf8(DataOutputStream out, String s) throws IOException {
        byte[] bytes = s.getBytes(StandardCharsets.UTF_8);
        out.writeInt(bytes.length);
        out.write(bytes);
    }

    private static final class AstNormalizer extends TreeScanner<NormalizedNode, Void> {
        private static final byte ENCODING_VERSION = 0x01;

        private final Map<String, Integer> alphaIds = new HashMap<>();
        private final TreeSet<String> shingles = new TreeSet<>();
        private final Deque<Frame> frames = new ArrayDeque<>();
        private final MessageDigest sha256;

        private AstNormalizer() {
            try {
                this.sha256 = MessageDigest.getInstance("SHA-256");
            } catch (NoSuchAlgorithmException e) {
                throw new IllegalStateException("SHA-256 unavailable", e);
            }
        }

        NormalizedNode normalize(CompilationUnitTree unit) {
            NormalizedNode root = scan(unit, null);
            if (root == null) {
                throw new IllegalStateException("Normalization produced null root");
            }
            shingles.add(root.hashHex);
            return root;
        }

        TreeSet<String> shingles() {
            return shingles;
        }

        private void markHandled() {
            Frame top = frames.peek();
            if (top != null) {
                top.handled = true;
            }
        }

        @Override
        public NormalizedNode scan(Tree node, Void p) {
            if (node == null) {
                return null;
            }
            Frame frame = new Frame();
            frames.push(frame);
            NormalizedNode result;
            try {
                result = node.accept(this, p);
            } finally {
                frames.pop();
            }
            if (!frame.handled) {
                result = buildNode(
                    node.getKind().name(),
                    List.of(),
                    List.of(ChildSlot.list("children", frame.fallbackChildren))
                );
            }
            if (result == null) {
                throw new IllegalStateException("Null normalized node for tree kind: " + node.getKind());
            }
            Frame parent = frames.peek();
            if (parent != null && !parent.handled) {
                parent.fallbackChildren.add(result);
            }
            return result;
        }

        private NormalizedNode scanOne(Tree tree) {
            return tree == null ? null : scan(tree, null);
        }

        private List<NormalizedNode> scanList(List<? extends Tree> trees) {
            if (trees == null) {
                return null;
            }
            List<NormalizedNode> out = new ArrayList<>(trees.size());
            for (Tree t : trees) {
                out.add(scanOne(t));
            }
            return out;
        }

        private List<List<NormalizedNode>> scanListOfLists(List<? extends List<? extends Tree>> lists) {
            if (lists == null) {
                return null;
            }
            List<List<NormalizedNode>> out = new ArrayList<>(lists.size());
            for (List<? extends Tree> inner : lists) {
                out.add(scanList(inner));
            }
            return out;
        }

        private NameAttr normalizeName(Name name) {
            if (name == null) {
                return NameAttr.ofNull();
            }
            String s = name.toString();
            if (s.isEmpty()) {
                return NameAttr.ofEmpty();
            }
            if (isSpecialName(s)) {
                return NameAttr.ofSpecial(s);
            }
            int id = alphaIds.computeIfAbsent(s, k -> alphaIds.size());
            return NameAttr.ofId(id);
        }

        private static boolean isSpecialName(String s) {
            if (s.length() >= 2 && s.charAt(0) == '<' && s.charAt(s.length() - 1) == '>') {
                return true;
            }
            return switch (s) {
                case "this", "super", "class", "*", "new" -> true;
                default -> false;
            };
        }

        private NormalizedNode buildNode(String kind, List<Attr> attrs, List<ChildSlot> slots) {
            int nodeCount = 1;
            for (ChildSlot slot : slots) {
                nodeCount += slot.childNodeCount();
            }
            ByteArrayOutputStream baos = new ByteArrayOutputStream(128);
            try (DataOutputStream out = new DataOutputStream(baos)) {
                out.writeByte(ENCODING_VERSION);
                writeUtf8(out, kind);
                out.writeInt(attrs.size());
                for (Attr attr : attrs) {
                    writeUtf8(out, attr.key);
                    attr.value.writeTo(out);
                }
                out.writeInt(slots.size());
                for (ChildSlot slot : slots) {
                    slot.writeTo(out);
                }
                out.flush();
            } catch (IOException e) {
                throw new IllegalStateException("Failed to serialize normalized node", e);
            }
            sha256.reset();
            byte[] digest = sha256.digest(baos.toByteArray());
            String hashHex = HEX.formatHex(digest);
            if (nodeCount >= 3) {
                shingles.add(hashHex);
            }
            return new NormalizedNode(digest, hashHex, nodeCount);
        }

        @Override
        public NormalizedNode visitCompilationUnit(CompilationUnitTree node, Void p) {
            markHandled();
            NormalizedNode pkg = scanOne(node.getPackage());
            List<NormalizedNode> imports = scanList(node.getImports());
            List<NormalizedNode> typeDecls = scanList(node.getTypeDecls());
            NormalizedNode module = scanOne(node.getModule());
            return buildNode(node.getKind().name(), List.of(), List.of(
                ChildSlot.single("package", pkg),
                ChildSlot.list("imports", imports),
                ChildSlot.list("typeDecls", typeDecls),
                ChildSlot.single("module", module)
            ));
        }

        @Override
        public NormalizedNode visitPackage(PackageTree node, Void p) {
            markHandled();
            List<NormalizedNode> annotations = scanList(node.getAnnotations());
            NormalizedNode packageName = scanOne(node.getPackageName());
            return buildNode(node.getKind().name(), List.of(), List.of(
                ChildSlot.list("annotations", annotations),
                ChildSlot.single("packageName", packageName)
            ));
        }

        @Override
        public NormalizedNode visitImport(ImportTree node, Void p) {
            markHandled();
            NormalizedNode qid = scanOne(node.getQualifiedIdentifier());
            return buildNode(
                node.getKind().name(),
                List.of(new Attr("static", new BoolAttr(node.isStatic()))),
                List.of(ChildSlot.single("qualifiedIdentifier", qid))
            );
        }

        @Override
        public NormalizedNode visitClass(ClassTree node, Void p) {
            markHandled();
            NormalizedNode modifiers = scanOne(node.getModifiers());
            NameAttr simpleName = normalizeName(node.getSimpleName());
            List<NormalizedNode> typeParams = scanList(node.getTypeParameters());
            NormalizedNode extendsClause = scanOne(node.getExtendsClause());
            List<NormalizedNode> implementsClause = scanList(node.getImplementsClause());
            List<NormalizedNode> permitsClause = scanList(node.getPermitsClause());
            List<NormalizedNode> members = scanList(node.getMembers());
            return buildNode(
                node.getKind().name(),
                List.of(new Attr("name", simpleName)),
                List.of(
                    ChildSlot.single("modifiers", modifiers),
                    ChildSlot.list("typeParameters", typeParams),
                    ChildSlot.single("extendsClause", extendsClause),
                    ChildSlot.list("implementsClause", implementsClause),
                    ChildSlot.list("permitsClause", permitsClause),
                    ChildSlot.list("members", members)
                )
            );
        }

        @Override
        public NormalizedNode visitMethod(MethodTree node, Void p) {
            markHandled();
            NormalizedNode modifiers = scanOne(node.getModifiers());
            List<NormalizedNode> typeParams = scanList(node.getTypeParameters());
            NormalizedNode returnType = scanOne(node.getReturnType());
            NameAttr name = normalizeName(node.getName());
            NormalizedNode receiver = scanOne(node.getReceiverParameter());
            List<NormalizedNode> params = scanList(node.getParameters());
            List<NormalizedNode> throwsList = scanList(node.getThrows());
            NormalizedNode body = scanOne(node.getBody());
            NormalizedNode defaultVal = scanOne(node.getDefaultValue());
            return buildNode(
                node.getKind().name(),
                List.of(new Attr("name", name)),
                List.of(
                    ChildSlot.single("modifiers", modifiers),
                    ChildSlot.list("typeParameters", typeParams),
                    ChildSlot.single("returnType", returnType),
                    ChildSlot.single("receiverParameter", receiver),
                    ChildSlot.list("parameters", params),
                    ChildSlot.list("throws", throwsList),
                    ChildSlot.single("body", body),
                    ChildSlot.single("defaultValue", defaultVal)
                )
            );
        }

        @Override
        public NormalizedNode visitVariable(VariableTree node, Void p) {
            markHandled();
            NormalizedNode modifiers = scanOne(node.getModifiers());
            NormalizedNode type = scanOne(node.getType());
            NameAttr name = normalizeName(node.getName());
            NormalizedNode nameExpr = scanOne(node.getNameExpression());
            NormalizedNode initializer = scanOne(node.getInitializer());
            return buildNode(
                node.getKind().name(),
                List.of(new Attr("name", name)),
                List.of(
                    ChildSlot.single("modifiers", modifiers),
                    ChildSlot.single("type", type),
                    ChildSlot.single("nameExpression", nameExpr),
                    ChildSlot.single("initializer", initializer)
                )
            );
        }

        @Override
        public NormalizedNode visitEmptyStatement(EmptyStatementTree node, Void p) {
            markHandled();
            return buildNode(node.getKind().name(), List.of(), List.of());
        }

        @Override
        public NormalizedNode visitBlock(BlockTree node, Void p) {
            markHandled();
            List<NormalizedNode> stmts = scanList(node.getStatements());
            return buildNode(
                node.getKind().name(),
                List.of(new Attr("static", new BoolAttr(node.isStatic()))),
                List.of(ChildSlot.list("statements", stmts))
            );
        }

        @Override
        public NormalizedNode visitDoWhileLoop(DoWhileLoopTree node, Void p) {
            markHandled();
            NormalizedNode stmt = scanOne(node.getStatement());
            NormalizedNode cond = scanOne(node.getCondition());
            return buildNode(node.getKind().name(), List.of(), List.of(
                ChildSlot.single("statement", stmt),
                ChildSlot.single("condition", cond)
            ));
        }

        @Override
        public NormalizedNode visitWhileLoop(WhileLoopTree node, Void p) {
            markHandled();
            NormalizedNode cond = scanOne(node.getCondition());
            NormalizedNode stmt = scanOne(node.getStatement());
            return buildNode(node.getKind().name(), List.of(), List.of(
                ChildSlot.single("condition", cond),
                ChildSlot.single("statement", stmt)
            ));
        }

        @Override
        public NormalizedNode visitForLoop(ForLoopTree node, Void p) {
            markHandled();
            List<NormalizedNode> init = scanList(node.getInitializer());
            NormalizedNode cond = scanOne(node.getCondition());
            List<NormalizedNode> update = scanList(node.getUpdate());
            NormalizedNode stmt = scanOne(node.getStatement());
            return buildNode(node.getKind().name(), List.of(), List.of(
                ChildSlot.list("initializer", init),
                ChildSlot.single("condition", cond),
                ChildSlot.list("update", update),
                ChildSlot.single("statement", stmt)
            ));
        }

        @Override
        public NormalizedNode visitEnhancedForLoop(EnhancedForLoopTree node, Void p) {
            markHandled();
            NormalizedNode var = scanOne(node.getVariable());
            NormalizedNode expr = scanOne(node.getExpression());
            NormalizedNode stmt = scanOne(node.getStatement());
            return buildNode(node.getKind().name(), List.of(), List.of(
                ChildSlot.single("variable", var),
                ChildSlot.single("expression", expr),
                ChildSlot.single("statement", stmt)
            ));
        }

        @Override
        public NormalizedNode visitLabeledStatement(LabeledStatementTree node, Void p) {
            markHandled();
            NameAttr label = normalizeName(node.getLabel());
            NormalizedNode stmt = scanOne(node.getStatement());
            return buildNode(
                node.getKind().name(),
                List.of(new Attr("label", label)),
                List.of(ChildSlot.single("statement", stmt))
            );
        }

        @Override
        public NormalizedNode visitSwitch(SwitchTree node, Void p) {
            markHandled();
            NormalizedNode expr = scanOne(node.getExpression());
            List<NormalizedNode> cases = scanList(node.getCases());
            return buildNode(node.getKind().name(), List.of(), List.of(
                ChildSlot.single("expression", expr),
                ChildSlot.list("cases", cases)
            ));
        }

        @Override
        public NormalizedNode visitSwitchExpression(SwitchExpressionTree node, Void p) {
            markHandled();
            NormalizedNode expr = scanOne(node.getExpression());
            List<NormalizedNode> cases = scanList(node.getCases());
            return buildNode(node.getKind().name(), List.of(), List.of(
                ChildSlot.single("expression", expr),
                ChildSlot.list("cases", cases)
            ));
        }

        @Override
        public NormalizedNode visitCase(CaseTree node, Void p) {
            markHandled();
            CaseTree.CaseKind caseKind = node.getCaseKind();
            List<NormalizedNode> labels = scanList(node.getLabels());
            NormalizedNode guard = scanOne(node.getGuard());
            List<ChildSlot> slots = new ArrayList<>(3);
            slots.add(ChildSlot.list("labels", labels));
            slots.add(ChildSlot.single("guard", guard));
            if (caseKind == CaseTree.CaseKind.RULE) {
                slots.add(ChildSlot.single("body", scanOne(node.getBody())));
            } else {
                slots.add(ChildSlot.list("statements", scanList(node.getStatements())));
            }
            return buildNode(
                node.getKind().name(),
                List.of(new Attr("caseKind", new StringAttr(caseKind.name()))),
                slots
            );
        }

        @Override
        public NormalizedNode visitSynchronized(SynchronizedTree node, Void p) {
            markHandled();
            NormalizedNode expr = scanOne(node.getExpression());
            NormalizedNode block = scanOne(node.getBlock());
            return buildNode(node.getKind().name(), List.of(), List.of(
                ChildSlot.single("expression", expr),
                ChildSlot.single("block", block)
            ));
        }

        @Override
        public NormalizedNode visitTry(TryTree node, Void p) {
            markHandled();
            List<NormalizedNode> resources = scanList(node.getResources());
            NormalizedNode block = scanOne(node.getBlock());
            List<NormalizedNode> catches = scanList(node.getCatches());
            NormalizedNode finallyBlock = scanOne(node.getFinallyBlock());
            return buildNode(node.getKind().name(), List.of(), List.of(
                ChildSlot.list("resources", resources),
                ChildSlot.single("block", block),
                ChildSlot.list("catches", catches),
                ChildSlot.single("finallyBlock", finallyBlock)
            ));
        }

        @Override
        public NormalizedNode visitCatch(CatchTree node, Void p) {
            markHandled();
            NormalizedNode param = scanOne(node.getParameter());
            NormalizedNode block = scanOne(node.getBlock());
            return buildNode(node.getKind().name(), List.of(), List.of(
                ChildSlot.single("parameter", param),
                ChildSlot.single("block", block)
            ));
        }

        @Override
        public NormalizedNode visitConditionalExpression(ConditionalExpressionTree node, Void p) {
            markHandled();
            NormalizedNode cond = scanOne(node.getCondition());
            NormalizedNode trueExpr = scanOne(node.getTrueExpression());
            NormalizedNode falseExpr = scanOne(node.getFalseExpression());
            return buildNode(node.getKind().name(), List.of(), List.of(
                ChildSlot.single("condition", cond),
                ChildSlot.single("trueExpression", trueExpr),
                ChildSlot.single("falseExpression", falseExpr)
            ));
        }

        @Override
        public NormalizedNode visitIf(IfTree node, Void p) {
            markHandled();
            NormalizedNode cond = scanOne(node.getCondition());
            NormalizedNode thenStmt = scanOne(node.getThenStatement());
            NormalizedNode elseStmt = scanOne(node.getElseStatement());
            return buildNode(node.getKind().name(), List.of(), List.of(
                ChildSlot.single("condition", cond),
                ChildSlot.single("thenStatement", thenStmt),
                ChildSlot.single("elseStatement", elseStmt)
            ));
        }

        @Override
        public NormalizedNode visitExpressionStatement(ExpressionStatementTree node, Void p) {
            markHandled();
            NormalizedNode expr = scanOne(node.getExpression());
            return buildNode(node.getKind().name(), List.of(), List.of(
                ChildSlot.single("expression", expr)
            ));
        }

        @Override
        public NormalizedNode visitBreak(BreakTree node, Void p) {
            markHandled();
            NameAttr label = normalizeName(node.getLabel());
            return buildNode(
                node.getKind().name(),
                List.of(new Attr("label", label)),
                List.of()
            );
        }

        @Override
        public NormalizedNode visitContinue(ContinueTree node, Void p) {
            markHandled();
            NameAttr label = normalizeName(node.getLabel());
            return buildNode(
                node.getKind().name(),
                List.of(new Attr("label", label)),
                List.of()
            );
        }

        @Override
        public NormalizedNode visitReturn(ReturnTree node, Void p) {
            markHandled();
            NormalizedNode expr = scanOne(node.getExpression());
            return buildNode(node.getKind().name(), List.of(), List.of(
                ChildSlot.single("expression", expr)
            ));
        }

        @Override
        public NormalizedNode visitThrow(ThrowTree node, Void p) {
            markHandled();
            NormalizedNode expr = scanOne(node.getExpression());
            return buildNode(node.getKind().name(), List.of(), List.of(
                ChildSlot.single("expression", expr)
            ));
        }

        @Override
        public NormalizedNode visitAssert(AssertTree node, Void p) {
            markHandled();
            NormalizedNode cond = scanOne(node.getCondition());
            NormalizedNode detail = scanOne(node.getDetail());
            return buildNode(node.getKind().name(), List.of(), List.of(
                ChildSlot.single("condition", cond),
                ChildSlot.single("detail", detail)
            ));
        }

        @Override
        public NormalizedNode visitMethodInvocation(MethodInvocationTree node, Void p) {
            markHandled();
            List<NormalizedNode> typeArgs = scanList(node.getTypeArguments());
            NormalizedNode methodSelect = scanOne(node.getMethodSelect());
            List<NormalizedNode> args = scanList(node.getArguments());
            return buildNode(node.getKind().name(), List.of(), List.of(
                ChildSlot.list("typeArguments", typeArgs),
                ChildSlot.single("methodSelect", methodSelect),
                ChildSlot.list("arguments", args)
            ));
        }

        @Override
        public NormalizedNode visitNewClass(NewClassTree node, Void p) {
            markHandled();
            NormalizedNode enclosing = scanOne(node.getEnclosingExpression());
            List<NormalizedNode> typeArgs = scanList(node.getTypeArguments());
            NormalizedNode identifier = scanOne(node.getIdentifier());
            List<NormalizedNode> args = scanList(node.getArguments());
            NormalizedNode classBody = scanOne(node.getClassBody());
            return buildNode(node.getKind().name(), List.of(), List.of(
                ChildSlot.single("enclosingExpression", enclosing),
                ChildSlot.list("typeArguments", typeArgs),
                ChildSlot.single("identifier", identifier),
                ChildSlot.list("arguments", args),
                ChildSlot.single("classBody", classBody)
            ));
        }

        @Override
        public NormalizedNode visitNewArray(NewArrayTree node, Void p) {
            markHandled();
            NormalizedNode type = scanOne(node.getType());
            List<NormalizedNode> dims = scanList(node.getDimensions());
            List<NormalizedNode> inits = scanList(node.getInitializers());
            List<NormalizedNode> annots = scanList(node.getAnnotations());
            List<List<NormalizedNode>> dimAnnots = scanListOfLists(node.getDimAnnotations());
            return buildNode(node.getKind().name(), List.of(), List.of(
                ChildSlot.single("type", type),
                ChildSlot.list("dimensions", dims),
                ChildSlot.list("initializers", inits),
                ChildSlot.list("annotations", annots),
                ChildSlot.listOfLists("dimAnnotations", dimAnnots)
            ));
        }

        @Override
        public NormalizedNode visitLambdaExpression(LambdaExpressionTree node, Void p) {
            markHandled();
            List<NormalizedNode> params = scanList(node.getParameters());
            NormalizedNode body = scanOne(node.getBody());
            return buildNode(
                node.getKind().name(),
                List.of(new Attr("bodyKind", new StringAttr(node.getBodyKind().name()))),
                List.of(
                    ChildSlot.list("parameters", params),
                    ChildSlot.single("body", body)
                )
            );
        }

        @Override
        public NormalizedNode visitParenthesized(ParenthesizedTree node, Void p) {
            markHandled();
            NormalizedNode expr = scanOne(node.getExpression());
            return buildNode(node.getKind().name(), List.of(), List.of(
                ChildSlot.single("expression", expr)
            ));
        }

        @Override
        public NormalizedNode visitAssignment(AssignmentTree node, Void p) {
            markHandled();
            NormalizedNode var = scanOne(node.getVariable());
            NormalizedNode expr = scanOne(node.getExpression());
            return buildNode(node.getKind().name(), List.of(), List.of(
                ChildSlot.single("variable", var),
                ChildSlot.single("expression", expr)
            ));
        }

        @Override
        public NormalizedNode visitCompoundAssignment(CompoundAssignmentTree node, Void p) {
            markHandled();
            NormalizedNode var = scanOne(node.getVariable());
            NormalizedNode expr = scanOne(node.getExpression());
            return buildNode(node.getKind().name(), List.of(), List.of(
                ChildSlot.single("variable", var),
                ChildSlot.single("expression", expr)
            ));
        }

        @Override
        public NormalizedNode visitUnary(UnaryTree node, Void p) {
            markHandled();
            NormalizedNode expr = scanOne(node.getExpression());
            return buildNode(node.getKind().name(), List.of(), List.of(
                ChildSlot.single("expression", expr)
            ));
        }

        @Override
        public NormalizedNode visitBinary(BinaryTree node, Void p) {
            markHandled();
            NormalizedNode left = scanOne(node.getLeftOperand());
            NormalizedNode right = scanOne(node.getRightOperand());
            return buildNode(node.getKind().name(), List.of(), List.of(
                ChildSlot.single("leftOperand", left),
                ChildSlot.single("rightOperand", right)
            ));
        }

        @Override
        public NormalizedNode visitTypeCast(TypeCastTree node, Void p) {
            markHandled();
            NormalizedNode type = scanOne(node.getType());
            NormalizedNode expr = scanOne(node.getExpression());
            return buildNode(node.getKind().name(), List.of(), List.of(
                ChildSlot.single("type", type),
                ChildSlot.single("expression", expr)
            ));
        }

        @Override
        public NormalizedNode visitInstanceOf(InstanceOfTree node, Void p) {
            markHandled();
            NormalizedNode expr = scanOne(node.getExpression());
            NormalizedNode pattern = null;
            NormalizedNode type = null;
            if (node.getPattern() != null) {
                pattern = scanOne(node.getPattern());
            } else {
                type = scanOne(node.getType());
            }
            return buildNode(node.getKind().name(), List.of(), List.of(
                ChildSlot.single("expression", expr),
                ChildSlot.single("pattern", pattern),
                ChildSlot.single("type", type)
            ));
        }

        @Override
        public NormalizedNode visitBindingPattern(BindingPatternTree node, Void p) {
            markHandled();
            NormalizedNode var = scanOne(node.getVariable());
            return buildNode(node.getKind().name(), List.of(), List.of(
                ChildSlot.single("variable", var)
            ));
        }

        @Override
        public NormalizedNode visitDefaultCaseLabel(DefaultCaseLabelTree node, Void p) {
            markHandled();
            return buildNode(node.getKind().name(), List.of(), List.of());
        }

        @Override
        public NormalizedNode visitConstantCaseLabel(ConstantCaseLabelTree node, Void p) {
            markHandled();
            NormalizedNode expr = scanOne(node.getConstantExpression());
            return buildNode(node.getKind().name(), List.of(), List.of(
                ChildSlot.single("constantExpression", expr)
            ));
        }

        @Override
        public NormalizedNode visitPatternCaseLabel(PatternCaseLabelTree node, Void p) {
            markHandled();
            NormalizedNode pattern = scanOne(node.getPattern());
            return buildNode(node.getKind().name(), List.of(), List.of(
                ChildSlot.single("pattern", pattern)
            ));
        }

        @Override
        public NormalizedNode visitDeconstructionPattern(DeconstructionPatternTree node, Void p) {
            markHandled();
            NormalizedNode deconstructor = scanOne(node.getDeconstructor());
            List<NormalizedNode> nested = scanList(node.getNestedPatterns());
            return buildNode(node.getKind().name(), List.of(), List.of(
                ChildSlot.single("deconstructor", deconstructor),
                ChildSlot.list("nestedPatterns", nested)
            ));
        }

        @Override
        public NormalizedNode visitArrayAccess(ArrayAccessTree node, Void p) {
            markHandled();
            NormalizedNode expr = scanOne(node.getExpression());
            NormalizedNode index = scanOne(node.getIndex());
            return buildNode(node.getKind().name(), List.of(), List.of(
                ChildSlot.single("expression", expr),
                ChildSlot.single("index", index)
            ));
        }

        @Override
        public NormalizedNode visitMemberSelect(MemberSelectTree node, Void p) {
            markHandled();
            NormalizedNode expr = scanOne(node.getExpression());
            NameAttr id = normalizeName(node.getIdentifier());
            return buildNode(
                node.getKind().name(),
                List.of(new Attr("identifier", id)),
                List.of(ChildSlot.single("expression", expr))
            );
        }

        @Override
        public NormalizedNode visitMemberReference(MemberReferenceTree node, Void p) {
            markHandled();
            NormalizedNode qualifier = scanOne(node.getQualifierExpression());
            List<NormalizedNode> typeArgs = scanList(node.getTypeArguments());
            MemberReferenceTree.ReferenceMode mode = node.getMode();
            NameAttr name = (mode == MemberReferenceTree.ReferenceMode.NEW)
                ? NameAttr.ofSpecial(node.getName() == null ? "<init>" : node.getName().toString())
                : normalizeName(node.getName());
            return buildNode(
                node.getKind().name(),
                List.of(
                    new Attr("mode", new StringAttr(mode.name())),
                    new Attr("name", name)
                ),
                List.of(
                    ChildSlot.single("qualifierExpression", qualifier),
                    ChildSlot.list("typeArguments", typeArgs)
                )
            );
        }

        @Override
        public NormalizedNode visitIdentifier(IdentifierTree node, Void p) {
            markHandled();
            NameAttr name = normalizeName(node.getName());
            return buildNode(
                node.getKind().name(),
                List.of(new Attr("name", name)),
                List.of()
            );
        }

        @Override
        public NormalizedNode visitLiteral(LiteralTree node, Void p) {
            markHandled();
            return buildNode(
                node.getKind().name(),
                List.of(new Attr("literalType", new StringAttr(node.getKind().name()))),
                List.of()
            );
        }

        @Override
        public NormalizedNode visitPrimitiveType(PrimitiveTypeTree node, Void p) {
            markHandled();
            return buildNode(
                node.getKind().name(),
                List.of(new Attr("primitiveTypeKind", new StringAttr(node.getPrimitiveTypeKind().name()))),
                List.of()
            );
        }

        @Override
        public NormalizedNode visitArrayType(ArrayTypeTree node, Void p) {
            markHandled();
            NormalizedNode type = scanOne(node.getType());
            return buildNode(node.getKind().name(), List.of(), List.of(
                ChildSlot.single("type", type)
            ));
        }

        @Override
        public NormalizedNode visitParameterizedType(ParameterizedTypeTree node, Void p) {
            markHandled();
            NormalizedNode type = scanOne(node.getType());
            List<NormalizedNode> typeArgs = scanList(node.getTypeArguments());
            return buildNode(node.getKind().name(), List.of(), List.of(
                ChildSlot.single("type", type),
                ChildSlot.list("typeArguments", typeArgs)
            ));
        }

        @Override
        public NormalizedNode visitUnionType(UnionTypeTree node, Void p) {
            markHandled();
            List<NormalizedNode> alternatives = scanList(node.getTypeAlternatives());
            return buildNode(node.getKind().name(), List.of(), List.of(
                ChildSlot.list("typeAlternatives", alternatives)
            ));
        }

        @Override
        public NormalizedNode visitIntersectionType(IntersectionTypeTree node, Void p) {
            markHandled();
            List<NormalizedNode> bounds = scanList(node.getBounds());
            return buildNode(node.getKind().name(), List.of(), List.of(
                ChildSlot.list("bounds", bounds)
            ));
        }

        @Override
        public NormalizedNode visitTypeParameter(TypeParameterTree node, Void p) {
            markHandled();
            List<NormalizedNode> annotations = scanList(node.getAnnotations());
            NameAttr name = normalizeName(node.getName());
            List<NormalizedNode> bounds = scanList(node.getBounds());
            return buildNode(
                node.getKind().name(),
                List.of(new Attr("name", name)),
                List.of(
                    ChildSlot.list("annotations", annotations),
                    ChildSlot.list("bounds", bounds)
                )
            );
        }

        @Override
        public NormalizedNode visitWildcard(WildcardTree node, Void p) {
            markHandled();
            NormalizedNode bound = scanOne(node.getBound());
            return buildNode(node.getKind().name(), List.of(), List.of(
                ChildSlot.single("bound", bound)
            ));
        }

        @Override
        public NormalizedNode visitModifiers(ModifiersTree node, Void p) {
            markHandled();
            List<String> sortedFlags = new ArrayList<>();
            for (Modifier mod : node.getFlags()) {
                sortedFlags.add(mod.name());
            }
            sortedFlags.sort(String::compareTo);
            List<NormalizedNode> annotations = scanList(node.getAnnotations());
            return buildNode(
                node.getKind().name(),
                List.of(new Attr("flags", new StringListAttr(sortedFlags))),
                List.of(ChildSlot.list("annotations", annotations))
            );
        }

        @Override
        public NormalizedNode visitAnnotation(AnnotationTree node, Void p) {
            markHandled();
            NormalizedNode annotationType = scanOne(node.getAnnotationType());
            List<NormalizedNode> args = scanList(node.getArguments());
            return buildNode(node.getKind().name(), List.of(), List.of(
                ChildSlot.single("annotationType", annotationType),
                ChildSlot.list("arguments", args)
            ));
        }

        @Override
        public NormalizedNode visitAnnotatedType(AnnotatedTypeTree node, Void p) {
            markHandled();
            List<NormalizedNode> annotations = scanList(node.getAnnotations());
            NormalizedNode underlying = scanOne(node.getUnderlyingType());
            return buildNode(node.getKind().name(), List.of(), List.of(
                ChildSlot.list("annotations", annotations),
                ChildSlot.single("underlyingType", underlying)
            ));
        }

        @Override
        public NormalizedNode visitModule(ModuleTree node, Void p) {
            markHandled();
            List<NormalizedNode> annotations = scanList(node.getAnnotations());
            NormalizedNode name = scanOne(node.getName());
            List<NormalizedNode> directives = scanList(node.getDirectives());
            return buildNode(
                node.getKind().name(),
                List.of(new Attr("moduleType", new StringAttr(node.getModuleType().name()))),
                List.of(
                    ChildSlot.list("annotations", annotations),
                    ChildSlot.single("name", name),
                    ChildSlot.list("directives", directives)
                )
            );
        }

        @Override
        public NormalizedNode visitExports(ExportsTree node, Void p) {
            markHandled();
            NormalizedNode pkg = scanOne(node.getPackageName());
            List<NormalizedNode> modules = scanList(node.getModuleNames());
            return buildNode(node.getKind().name(), List.of(), List.of(
                ChildSlot.single("packageName", pkg),
                ChildSlot.list("moduleNames", modules)
            ));
        }

        @Override
        public NormalizedNode visitOpens(OpensTree node, Void p) {
            markHandled();
            NormalizedNode pkg = scanOne(node.getPackageName());
            List<NormalizedNode> modules = scanList(node.getModuleNames());
            return buildNode(node.getKind().name(), List.of(), List.of(
                ChildSlot.single("packageName", pkg),
                ChildSlot.list("moduleNames", modules)
            ));
        }

        @Override
        public NormalizedNode visitProvides(ProvidesTree node, Void p) {
            markHandled();
            NormalizedNode service = scanOne(node.getServiceName());
            List<NormalizedNode> impls = scanList(node.getImplementationNames());
            return buildNode(node.getKind().name(), List.of(), List.of(
                ChildSlot.single("serviceName", service),
                ChildSlot.list("implementationNames", impls)
            ));
        }

        @Override
        public NormalizedNode visitRequires(RequiresTree node, Void p) {
            markHandled();
            NormalizedNode moduleName = scanOne(node.getModuleName());
            return buildNode(
                node.getKind().name(),
                List.of(
                    new Attr("static", new BoolAttr(node.isStatic())),
                    new Attr("transitive", new BoolAttr(node.isTransitive()))
                ),
                List.of(ChildSlot.single("moduleName", moduleName))
            );
        }

        @Override
        public NormalizedNode visitUses(UsesTree node, Void p) {
            markHandled();
            NormalizedNode service = scanOne(node.getServiceName());
            return buildNode(node.getKind().name(), List.of(), List.of(
                ChildSlot.single("serviceName", service)
            ));
        }

        @Override
        public NormalizedNode visitErroneous(ErroneousTree node, Void p) {
            markHandled();
            List<NormalizedNode> errorTrees = scanList(node.getErrorTrees());
            return buildNode(node.getKind().name(), List.of(), List.of(
                ChildSlot.list("errorTrees", errorTrees)
            ));
        }

        @Override
        public NormalizedNode visitYield(YieldTree node, Void p) {
            markHandled();
            NormalizedNode value = scanOne(node.getValue());
            return buildNode(node.getKind().name(), List.of(), List.of(
                ChildSlot.single("value", value)
            ));
        }

        @Override
        public NormalizedNode visitOther(Tree node, Void p) {
            markHandled();
            return buildNode(node.getKind().name(), List.of(), List.of());
        }
    }
}
