import type { RouteView } from '@relay/shared';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import {
  Button,
  Checkbox,
  ErrorNote,
  Field,
  Input,
  Loaded,
  Page,
  Panel,
  Select,
  Textarea,
} from '../components/ui.js';
import { Waterfall } from '../components/waterfall.js';
import { api } from '../lib/api.js';
import {
  ask,
  EXAMPLES,
  loadTimings,
  paraphrase,
  rememberedKey,
  rememberKey,
  type Answer,
} from '../lib/playground.js';

interface Turn {
  id: number;
  question: string;
  answer?: Answer;
  error?: unknown;
}

export default function Playground() {
  const routes = useQuery({ queryKey: ['routes'], queryFn: () => api<RouteView[]>('/routes') });
  const [key, setKey] = useState(rememberedKey);
  const [route, setRoute] = useState('');
  const [system, setSystem] = useState('');
  const [question, setQuestion] = useState<string>(EXAMPLES[0][0]);
  const [reworded, setReworded] = useState(false);
  const [turns, setTurns] = useState<Turn[]>([]);
  const running = useRef<AbortController>(undefined);
  const [busy, setBusy] = useState(false);
  useEffect(() => () => running.current?.abort(), []);

  const send = async () => {
    const id = Date.now();
    const content = reworded ? paraphrase(question) : question;
    const update = (change: Partial<Turn>) =>
      setTurns((all) => all.map((turn) => (turn.id === id ? { ...turn, ...change } : turn)));
    const controller = new AbortController();
    running.current = controller;
    rememberKey(key);
    setBusy(true);
    // Each question stands alone, so that the caches can recognise it.
    setTurns((all) => [{ id, question: content }, ...all]);
    try {
      const stream = ask({
        key,
        model: route || (routes.data?.[0]?.alias ?? ''),
        messages: [
          ...(system.trim() ? [{ role: 'system' as const, content: system }] : []),
          { role: 'user', content },
        ],
        signal: controller.signal,
      });
      for await (const answer of stream) update({ answer });
    } catch (error) {
      if (!controller.signal.aborted) update({ error });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Page
      title="Playground"
      intro="Ask the same question twice to see the cache at work, then word it differently."
    >
      <div className="grid items-start gap-4 lg:grid-cols-[22rem_1fr]">
        <Panel className="lg:sticky lg:top-6">
          <form
            className="grid gap-4 p-4"
            onSubmit={(event) => {
              event.preventDefault();
              void send();
            }}
          >
            <Field label="API key" hint="Stays in this browser tab.">
              {(props) => (
                <Input
                  {...props}
                  required
                  type="password"
                  autoComplete="off"
                  placeholder="rk_live_…"
                  value={key}
                  onChange={(event) => setKey(event.target.value.trim())}
                />
              )}
            </Field>
            <Field label="Route">
              {(props) => (
                <Select
                  {...props}
                  value={route || routes.data?.[0]?.alias}
                  onChange={(event) => setRoute(event.target.value)}
                >
                  {routes.data?.map(({ id, alias }) => (
                    <option key={id} value={alias}>
                      {alias}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Instructions" hint="Optional system message.">
              {(props) => (
                <Textarea
                  {...props}
                  rows={2}
                  value={system}
                  onChange={(event) => setSystem(event.target.value)}
                />
              )}
            </Field>
            <Field label="Question">
              {(props) => (
                <Textarea
                  {...props}
                  required
                  rows={3}
                  value={question}
                  onChange={(event) => setQuestion(event.target.value)}
                />
              )}
            </Field>
            <Checkbox
              label="Paraphrase it"
              hint={question.trim() ? `Sends “${paraphrase(question)}”` : ''}
              checked={reworded}
              onChange={(event) => setReworded(event.target.checked)}
            />
            {busy ? (
              <Button onClick={() => running.current?.abort()}>Stop</Button>
            ) : (
              <Button type="submit" look="primary">
                Send
              </Button>
            )}
            <div className="grid justify-items-start gap-1 border-t border-line pt-3">
              <span className="text-dim">Examples</span>
              {EXAMPLES.map(([example]) => (
                <button
                  key={example}
                  type="button"
                  className="text-left underline decoration-control underline-offset-4 hover:decoration-text"
                  onClick={() => setQuestion(example)}
                >
                  {example}
                </button>
              ))}
            </div>
          </form>
        </Panel>
        <div className="grid min-w-0 gap-4" aria-live="polite">
          {turns.length === 0 && (
            <p className="p-4 text-dim">Answers appear here, with their timing.</p>
          )}
          {turns.map((turn) => (
            <TurnPanel key={turn.id} turn={turn} />
          ))}
        </div>
      </div>
    </Page>
  );
}

function TurnPanel({ turn: { question, answer, error } }: { turn: Turn }) {
  return (
    <article className="grid gap-4 rounded-md border border-line bg-panel p-4">
      <h2>{question}</h2>
      {answer && (
        <>
          <p className="max-w-prose break-words whitespace-pre-wrap">{answer.text}</p>
          <dl className="flex flex-wrap gap-x-6 gap-y-2">
            {answer.headers.map(({ label, value }) => (
              <div key={label}>
                <dt className="text-dim">{label}</dt>
                <dd className="font-mono">{value}</dd>
              </div>
            ))}
          </dl>
        </>
      )}
      <ErrorNote error={error} />
      {answer?.requestId && (answer.done || error !== undefined) && (
        <Timing id={answer.requestId} />
      )}
    </article>
  );
}

function Timing({ id }: { id: string }) {
  const timings = useQuery({
    queryKey: ['request', id],
    queryFn: () => loadTimings(id),
    staleTime: Infinity,
    retry: false,
  });
  return (
    <div className="border-t border-line pt-3">
      <Loaded query={timings}>{(request) => <Waterfall request={request} />}</Loaded>
    </div>
  );
}
