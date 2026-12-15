import { Input } from "../../../ui/input";
import type { Topic } from "../domain/classify";

export function validCategories(topics: Topic[]) {
  const names = topics.map((t) => t.name.trim().toLowerCase());
  return !names.includes("") && new Set(names).size === names.length;
}
export function CategoryEditor({
  topics,
  change,
}: {
  topics: Topic[];
  change: (next: Topic[]) => void;
}) {
  return (
    <>
      <p className="muted">
        Start empty to let the AI discover categories, or define your own. The
        AI can suggest more for unmatched tabs. Saving a set here makes no AI
        request.
      </p>
      {topics.map((topic, i) => {
        function edit(patch: Partial<Topic>) {
          change(topics.map((t, j) => (i === j ? { ...t, ...patch } : t)));
        }
        return (
          <div key={i} className="sort-category">
            <Input
              aria-label={`Category ${i + 1} name`}
              maxLength={70}
              placeholder="Category name"
              value={topic.name}
              onChange={(e) => {
                edit({ name: e.currentTarget.value });
              }}
            />
            <Input
              aria-label={`Category ${i + 1} description`}
              placeholder="What belongs here? (optional)"
              maxLength={170}
              value={topic.description}
              onChange={(e) => {
                edit({ description: e.currentTarget.value });
              }}
            />
            <button
              aria-label={`Remove category ${i + 1}`}
              onClick={() => {
                change(topics.filter((_, j) => i !== j));
              }}
            >
              Remove
            </button>
          </div>
        );
      })}
      <div className="row">
        <button
          disabled={topics.length >= 254}
          onClick={() => {
            change([...topics, { name: "", description: "" }]);
          }}
        >
          Add category
        </button>
      </div>
    </>
  );
}
