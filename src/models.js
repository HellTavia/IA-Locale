// Catalogue des modèles proposés. Tout reste modifiable dans les réglages.

// Modèles Ollama pour le PC. « vram » = mémoire de la carte graphique conseillée
// pour que tout tienne dedans (le plus rapide).
export const PC_MODELS = [
  { id: 'qwen2.5-coder:14b', label: 'Qwen 2.5 Coder 14B', size: '9 Go', modes: ['code'], vram: '12 Go',
    note: 'Spécialiste du code, le plus gros qui tient entièrement dans une carte 12 Go (RTX 3060…).' },
  { id: 'qwen3.5:9b', label: 'Qwen 3.5 9B', size: '6,6 Go', modes: ['chat', 'code'], vram: '8 Go',
    note: 'Polyvalent et récent, très bon en français. Peut « réfléchir » avant de répondre. Comprend les images.' },
  { id: 'qwen2.5-coder:7b', label: 'Qwen 2.5 Coder 7B', size: '4,7 Go', modes: ['code'], vram: '8 Go',
    note: 'Plus rapide, un peu moins bon. Le bon choix pour une carte 8 Go (RTX 3060 Ti…).' },
  { id: 'qwen3.5:4b', label: 'Qwen 3.5 4B', size: '3,4 Go', modes: ['chat', 'code'], vram: '6 Go',
    note: 'Pour une carte 6 Go. Comprend aussi les images.' },
  { id: 'qwen3.5:2b', label: 'Qwen 3.5 2B', size: '2,7 Go', modes: ['chat'], vram: '4 Go',
    note: 'Pour une carte 4 Go (GTX 970, 1050 Ti…). Comprend aussi les images.' },
  { id: 'qwen2.5-coder:3b', label: 'Qwen 2.5 Coder 3B', size: '1,9 Go', modes: ['code'], vram: '4 Go',
    note: 'Code sur une carte 4 Go.' },
];

// Modèles MoE (« mélange d'experts ») : très gros, mais seule une petite partie
// travaille pour chaque mot. Ils débordent de la carte graphique et utilisent la
// RAM du PC : il en faut beaucoup, et ils sont plus lents qu'un modèle qui tient en VRAM.
export const PC_MOE_MODELS = [
  { id: 'qwen3-coder:30b', label: 'Qwen3 Coder 30B', size: '19 Go', modes: ['code'], active: '3,3 milliards',
    ram: '28 Go', mem: '~20 Go', note: 'Le meilleur pour le code dans cette catégorie, bien au-dessus du Coder 14B.' },
  { id: 'qwen3.6:35b', label: 'Qwen 3.6 35B', size: '24 Go', modes: ['chat', 'code'], active: '3 milliards',
    ram: '32 Go', mem: '~26 Go', note: 'Polyvalent, très bon en français, comprend les images, peut réfléchir avant de répondre.' },
  { id: 'gpt-oss:20b', label: 'gpt-oss 20B (OpenAI)', size: '13 Go', modes: ['chat', 'code'], active: '3,6 milliards',
    ram: '20 Go', mem: '~14 Go', note: 'Le plus léger des MoE, bon en raisonnement. Plutôt en anglais, correct en français.' },
  { id: 'gpt-oss:120b', label: 'gpt-oss 120B (OpenAI)', size: '65 Go', modes: ['chat', 'code'], active: '5,1 milliards',
    ram: '80 Go', mem: '~62 Go', note: 'Le plus fort de la liste, mais lent : pour les tâches longues, quand on peut attendre.' },
];

// Modèles GGUF pour le téléphone (llama.cpp intégré à l'appli).
export const PHONE_MODELS = [
  { file: 'Qwen3.5-4B-Q4_K_M.gguf', label: 'Qwen 3.5 4B', size: '2,7 Go', modes: ['chat', 'code'],
    url: 'https://huggingface.co/unsloth/Qwen3.5-4B-GGUF/resolve/main/Qwen3.5-4B-Q4_K_M.gguf',
    note: 'Le meilleur choix pour discuter sur un téléphone avec 8 Go de RAM (Pixel 7).' },
  { file: 'qwen2.5-coder-3b-instruct-q4_k_m.gguf', label: 'Qwen 2.5 Coder 3B', size: '2,1 Go', modes: ['code'],
    url: 'https://huggingface.co/Qwen/Qwen2.5-Coder-3B-Instruct-GGUF/resolve/main/qwen2.5-coder-3b-instruct-q4_k_m.gguf',
    note: 'Spécialisé code, reste rapide sur téléphone.' },
  { file: 'Qwen3.5-2B-Q4_K_M.gguf', label: 'Qwen 3.5 2B', size: '1,3 Go', modes: ['chat', 'code'],
    url: 'https://huggingface.co/unsloth/Qwen3.5-2B-GGUF/resolve/main/Qwen3.5-2B-Q4_K_M.gguf',
    note: 'Léger : pour les téléphones avec 4 Go de RAM ou pour aller plus vite.' },
];

export const DEFAULT_SETTINGS = {
  pcUrl: 'http://localhost:11434',
  pcModel: { chat: 'qwen3.5:9b', code: 'qwen2.5-coder:14b' },
  pcCtx: 8192,
  keepAlive: '30m', // durée de maintien en mémoire sur le PC
  phoneModel: { chat: 'Qwen3.5-4B-Q4_K_M.gguf', code: 'qwen2.5-coder-3b-instruct-q4_k_m.gguf' },
  phoneCtx: 4096,
  priority: 'auto', // auto | pc | phone
  localServer: false, // partage le modèle du téléphone avec les autres applis (127.0.0.1:11434)
  temperature: { chat: 0.7, code: 0.2 },
  think: { chat: false, code: false },
  maxTokens: { chat: 2048, code: 4096 },
  system: {
    chat: "Tu es un assistant utile, précis et chaleureux. Réponds en français, sauf si l'on t'écrit dans une autre langue. Utilise le Markdown quand cela rend la réponse plus claire. Si tu ne sais pas, dis-le.",
    code: "Tu es un assistant de programmation expert. Donne du code complet, correct et prêt à l'emploi, dans des blocs ```langage. Quand on te montre une erreur, explique la cause puis donne la correction. Sois concis dans les explications et réponds en français.",
  },
};
