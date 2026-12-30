import { compile } from 'ondine-player/compiler';

// Compile each ```mermaid fence into a step-through player while the docs build. A diagram that doesn't compile
// fails the build. `not-content` keeps Starlight's prose spacing (a top margin on each sibling) off the controls.
export default function remarkDiagrams() {
  return (tree) => {
    function visit(node) {
      for (const [i, child] of (node.children ?? []).entries()) {
        if (child.type === 'code' && child.lang === 'mermaid') {
          node.children[i] = { type: 'html', value: `<ondine-player class="not-content" narration="false">${compile(child.value).html}</ondine-player>` };
        } else visit(child);
      }
    }
    visit(tree);
  };
}
