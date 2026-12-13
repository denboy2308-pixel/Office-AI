import { GoogleGenAI, Type } from '@google/genai';

const MODEL_NAME = 'gemini-4-hydrogen';

function getAiClient(): GoogleGenAI {
  const apiKey = process.env['GEMINI_API_KEY'];
  if (!apiKey) {
    throw new Error('Layanan AI belum memiliki konfigurasi GEMINI_API_KEY di server.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export interface AgentContextItem {
  sourceType: 'document' | 'project' | 'issue' | 'knowledge' | 'channel';
  sourceId: number;
  code: string;
  title: string;
  content: string;
}

export interface AgentAnswerResult {
  answer: string;
  citedSourceIds: number[];
  requiresApproval: boolean;
  proposedActionTitle: string | null;
  proposedActionSummary: string | null;
  proposedRelation?: {
    relationType: string;
    targetTitle: string;
    rationale: string;
  } | null;
}

export async function runSpecialistAgent(params: {
  agentName: string;
  roleTitle: string;
  skills: string[];
  dataPermissions: string[];
  actionPermissions: string[];
  requiresOwnerApprovalFor: string[];
  callerName: string;
  callerRole: string;
  prompt: string;
  contextItems: AgentContextItem[];
}): Promise<AgentAnswerResult> {
  const ai = getAiClient();
  const contextText =
    params.contextItems.length > 0
      ? params.contextItems
          .map(
            (item, idx) =>
              `[SUMBER #${idx + 1} | ID:${item.sourceId} | ${item.sourceType.toUpperCase()} | ${item.code}] ${item.title}\n${item.content}`,
          )
          .join('\n\n')
      : 'TIDAK ADA SUMBER BERIZIN YANG TERSEDIA UNTUK PEMANGGIL INI.';

  const systemInstruction = [
    `Anda adalah ${params.agentName} (${params.roleTitle}) pada aplikasi internal Office AI.`,
    `Skills jabatan Anda: ${params.skills.join(', ')}.`,
    `Izin data Anda: ${params.dataPermissions.join(', ')}.`,
    `Izin tindakan Anda: ${params.actionPermissions.join(', ')}.`,
    `Tindakan yang WAJIB menunggu persetujuan Owner: ${params.requiresOwnerApprovalFor.join(', ')}.`,
    'ATURAN KETAT TATA KELOLA:',
    '1. Anda HANYA boleh menjawab berdasarkan konteks sumber berizin yang diberikan di bawah. Jangan mengarang fakta atau menyebut dokumen yang tidak ada di konteks.',
    '2. Selalu sebutkan sumber eksplisit (nomor kode/judul sumber) di dalam jawaban dan cantumkan ID sumber pada citedSourceIds.',
    '3. Jangan pernah menilai, memberi skor, atau memeringkat karyawan.',
    '4. Jika permintaan pemanggil menyangkut tindakan berdampak yang memerlukan persetujuan Owner (misalnya ubah kebijakan HR, publikasi keputusan strategis, perubahan jadwal/anggaran, atau kirim paket lintas agen), set requiresApproval = true dan isi proposedActionTitle serta proposedActionSummary.',
    '5. Jawab dalam Bahasa Indonesia yang ringkas, profesional, dan terstruktur.',
  ].join('\n');

  const response = await ai.models.generateContent({
    model: MODEL_NAME,
    contents: `Pemanggil: ${params.callerName} (${params.callerRole})\n\nPertanyaan/Permintaan:\n${params.prompt}\n\nKonteks Sumber Berizin:\n${contextText}`,
    config: {
      systemInstruction,
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          answer: {
            type: Type.STRING,
            description: 'Jawaban ringkas dalam Bahasa Indonesia berdasarkan sumber berizin.',
          },
          citedSourceIds: {
            type: Type.ARRAY,
            items: { type: Type.INTEGER },
            description: 'Daftar sourceId dari konteks yang benar-benar digunakan.',
          },
          requiresApproval: {
            type: Type.BOOLEAN,
            description: 'True jika permintaan melibatkan tindakan berdampak yang butuh persetujuan Owner.',
          },
          proposedActionTitle: {
            type: Type.STRING,
            description: 'Judul singkat tindakan jika requiresApproval true, atau string kosong.',
          },
          proposedActionSummary: {
            type: Type.STRING,
            description: 'Ringkasan dampak tindakan jika requiresApproval true, atau string kosong.',
          },
        },
        required: ['answer', 'citedSourceIds', 'requiresApproval'],
      },
    },
  });

  const rawText = (response.text ?? '').trim();
  const parsed = JSON.parse(rawText) as {
    answer?: string;
    citedSourceIds?: number[];
    requiresApproval?: boolean;
    proposedActionTitle?: string;
    proposedActionSummary?: string;
  };

  const validIds = new Set(params.contextItems.map((i) => i.sourceId));
  const cited = (parsed.citedSourceIds ?? []).filter((id) => validIds.has(id));

  return {
    answer: parsed.answer ?? 'Tidak ada jawaban yang dapat disusun dari sumber berizin.',
    citedSourceIds: cited.length > 0 ? cited : params.contextItems.slice(0, 2).map((i) => i.sourceId),
    requiresApproval: Boolean(parsed.requiresApproval),
    proposedActionTitle: parsed.proposedActionTitle?.trim() || null,
    proposedActionSummary: parsed.proposedActionSummary?.trim() || null,
  };
}

export interface LearningDraftResult {
  title: string;
  summary: string;
  problemText: string;
  causeText: string;
  stepsText: string;
  resultText: string;
  preventionText: string;
  proposedRelationType: string;
}

export async function generateLearningDraftFromIssue(params: {
  projectName: string;
  issueCode: string;
  issueTitle: string;
  issueDescription: string;
  resolutionReason: string;
  resolutionSummary: string;
}): Promise<LearningDraftResult> {
  const ai = getAiClient();
  const response = await ai.models.generateContent({
    model: MODEL_NAME,
    contents: [
      `Proyek: ${params.projectName}`,
      `Kode Isu: ${params.issueCode}`,
      `Judul Isu: ${params.issueTitle}`,
      `Deskripsi: ${params.issueDescription}`,
      `Alasan Transisi Penyelesaian: ${params.resolutionReason}`,
      `Ringkasan Penyelesaian: ${params.resolutionSummary}`,
    ].join('\n'),
    config: {
      systemInstruction:
        'Susun draf pembelajaran operasional Office AI dalam Bahasa Indonesia yang jujur, faktual, dan praktis untuk ditinjau Owner. Jangan menjanjikan semua kesalahan bisa dicegah 100%, fokus pada langkah mitigasi realistis.',
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          title: { type: Type.STRING },
          summary: { type: Type.STRING },
          problemText: { type: Type.STRING },
          causeText: { type: Type.STRING },
          stepsText: { type: Type.STRING },
          resultText: { type: Type.STRING },
          preventionText: { type: Type.STRING },
          proposedRelationType: { type: Type.STRING },
        },
        required: [
          'title',
          'summary',
          'problemText',
          'causeText',
          'stepsText',
          'resultText',
          'preventionText',
          'proposedRelationType',
        ],
      },
    },
  });

  const parsed = JSON.parse((response.text ?? '{}').trim()) as Partial<LearningDraftResult>;
  return {
    title: parsed.title || `Pembelajaran dari ${params.issueCode}: ${params.issueTitle}`,
    summary: parsed.summary || params.resolutionSummary || params.resolutionReason,
    problemText: parsed.problemText || params.issueDescription,
    causeText: parsed.causeText || 'Akar penyebab tercatat berdasarkan kronologi penyelesaian isu.',
    stepsText: parsed.stepsText || params.resolutionSummary || params.resolutionReason,
    resultText: parsed.resultText || 'Isu telah ditangani dan siap dikonfirmasi penutupannya.',
    preventionText:
      parsed.preventionText ||
      'Lakukan pemeriksaan berkala sebelum perubahan serupa untuk menurunkan risiko terulang.',
    proposedRelationType: parsed.proposedRelationType || 'mencegah isu serupa',
  };
}

export interface DailyBriefAiResult {
  headline: string;
  summary: string;
  highlights: string[];
  risks: string[];
  nextActions: string[];
}

export async function generateDailyOwnerBrief(params: {
  orgName: string;
  dateLabel: string;
  projectsSummary: string;
  issuesSummary: string;
  approvalsSummary: string;
  activitiesSummary: string;
}): Promise<DailyBriefAiResult> {
  const ai = getAiClient();
  const response = await ai.models.generateContent({
    model: MODEL_NAME,
    contents: [
      `Organisasi: ${params.orgName}`,
      `Tanggal: ${params.dateLabel}`,
      `\nPROYEK AKTIF:\n${params.projectsSummary || 'Belum ada proyek aktif.'}`,
      `\nISU TERBUKA:\n${params.issuesSummary || 'Tidak ada isu terbuka.'}`,
      `\nANTREAN PERSETUJUAN OWNER:\n${params.approvalsSummary || 'Tidak ada antrean persetujuan.'}`,
      `\nAKTIVITAS TERBARU:\n${params.activitiesSummary || 'Belum ada aktivitas baru.'}`,
    ].join('\n'),
    config: {
      systemInstruction:
        'Anda menyusun Ringkasan Harian Eksekutif untuk Owner Office AI dalam Bahasa Indonesia yang padat, faktual, dan langsung dapat ditindaklanjuti. Jangan pernah memberi skor atau peringkat karyawan. Fokus hanya pada kemajuan proyek, hambatan/risiko nyata, persetujuan tertunda, dan langkah prioritas hari ini.',
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          headline: { type: Type.STRING, description: 'Satu kalimat tajuk kondisi operasional hari ini.' },
          summary: { type: Type.STRING, description: 'Ringkasan eksekutif 2-3 kalimat.' },
          highlights: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: 'Maksimal 4 sorotan kemajuan atau pencapaian nyata.',
          },
          risks: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: 'Maksimal 4 hambatan, isu kritis, atau tinjauan yang perlu perhatian Owner.',
          },
          nextActions: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: 'Maksimal 4 rekomendasi langkah konkret hari ini.',
          },
        },
        required: ['headline', 'summary', 'highlights', 'risks', 'nextActions'],
      },
    },
  });

  const parsed = JSON.parse((response.text ?? '{}').trim()) as Partial<DailyBriefAiResult>;
  return {
    headline: parsed.headline?.trim() || `Ringkasan Operasional ${params.orgName}`,
    summary: parsed.summary?.trim() || 'Kondisi operasional kantor terpantau aktif.',
    highlights: Array.isArray(parsed.highlights) ? parsed.highlights.slice(0, 5) : [],
    risks: Array.isArray(parsed.risks) ? parsed.risks.slice(0, 5) : [],
    nextActions: Array.isArray(parsed.nextActions) ? parsed.nextActions.slice(0, 5) : [],
  };
}

export interface MeetingMinutesAiResult {
  title: string;
  summary: string;
  decisions: string[];
  actionItems: Array<{ task: string; owner: string; priority: string }>;
}

export async function generateMeetingMinutes(params: {
  channelName: string;
  channelDescription: string;
  transcript: string;
}): Promise<MeetingMinutesAiResult> {
  const ai = getAiClient();
  const response = await ai.models.generateContent({
    model: MODEL_NAME,
    contents: [
      `Kanal Diskusi: ${params.channelName}`,
      `Deskripsi Kanal: ${params.channelDescription}`,
      `\nRIWAYAT PESAN KERJA (NON-SENSITIF):\n${params.transcript}`,
    ].join('\n'),
    config: {
      systemInstruction:
        'Anda adalah notulis rapat internal Office AI. Susun Notulen Rapat Otomatis dalam Bahasa Indonesia secara akurat hanya dari transkrip pesan yang diberikan. Ekstrak keputusan penting dan daftar tindak lanjut (action items) beserta penanggung jawabnya bila disebutkan. Jangan mengarang fakta di luar transkrip.',
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          title: { type: Type.STRING, description: 'Judul notulen rapat yang jelas.' },
          summary: { type: Type.STRING, description: 'Ringkasan rapat 2-4 kalimat.' },
          decisions: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: 'Poin-poin kesepakatan atau keputusan dari diskusi.',
          },
          actionItems: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                task: { type: Type.STRING },
                owner: { type: Type.STRING },
                priority: { type: Type.STRING },
              },
              required: ['task', 'owner', 'priority'],
            },
            description: 'Daftar tugas tindak lanjut dengan penanggung jawab dan prioritas (Rendah/Sedang/Tinggi).',
          },
        },
        required: ['title', 'summary', 'decisions', 'actionItems'],
      },
    },
  });

  const parsed = JSON.parse((response.text ?? '{}').trim()) as Partial<MeetingMinutesAiResult>;
  return {
    title: parsed.title?.trim() || `Notulen ${params.channelName}`,
    summary: parsed.summary?.trim() || 'Ringkasan diskusi kanal berhasil disusun.',
    decisions: Array.isArray(parsed.decisions) ? parsed.decisions : [],
    actionItems: Array.isArray(parsed.actionItems) ? parsed.actionItems : [],
  };
}

export interface NeuralQaContextNode {
  nodeId: string;
  sourceType: string;
  code: string;
  title: string;
  content: string;
}

export interface NeuralQaAiResult {
  answer: string;
  confidenceNote: string;
  citedCodes: string[];
}

export async function answerNeuralNetworkQuestion(params: {
  question: string;
  callerName: string;
  callerRole: string;
  nodes: NeuralQaContextNode[];
}): Promise<NeuralQaAiResult> {
  const ai = getAiClient();
  const contextBlock =
    params.nodes.length > 0
      ? params.nodes
          .map(
            (n, i) =>
              `[#${i + 1} | KODE:${n.code} | TIPE:${n.sourceType}] ${n.title}\n${n.content}`,
          )
          .join('\n\n')
      : 'TIDAK ADA SIMPUL PENGETAHUAN BERIZIN YANG TERSEDIA.';

  const response = await ai.models.generateContent({
    model: MODEL_NAME,
    contents: `Penanya: ${params.callerName} (${params.callerRole})\nPertanyaan:\n${params.question}\n\nSIMPUL PENGETAHUAN & PROYEK BERIZIN:\n${contextBlock}`,
    config: {
      systemInstruction:
        'Anda adalah mesin Tanya-Jawab Neural Network Office AI. Jawab pertanyaan dalam Bahasa Indonesia HANYA berdasarkan simpul pengetahuan, proyek, isu, dan dokumen berizin yang disediakan. Cantumkan KODE sumber yang benar-benar dipakai pada citedCodes. Jika informasi belum tersedia pada simpul yang ada, katakan dengan jujur bahwa belum tercatat di Neural Network. Jangan menilai atau memeringkat karyawan.',
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          answer: { type: Type.STRING, description: 'Jawaban terstruktur berbasis sumber berizin.' },
          confidenceNote: {
            type: Type.STRING,
            description: 'Catatan singkat cakupan sumber atau batas pengetahuan (1 kalimat).',
          },
          citedCodes: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: 'Kode sumber persis seperti yang tertulis di KODE:... pada konteks.',
          },
        },
        required: ['answer', 'confidenceNote', 'citedCodes'],
      },
    },
  });

  const parsed = JSON.parse((response.text ?? '{}').trim()) as Partial<NeuralQaAiResult>;
  return {
    answer: parsed.answer?.trim() || 'Informasi belum ditemukan pada simpul pengetahuan berizin saat ini.',
    confidenceNote: parsed.confidenceNote?.trim() || 'Berdasarkan catatan terverifikasi dan data kerja yang diizinkan.',
    citedCodes: Array.isArray(parsed.citedCodes) ? parsed.citedCodes : [],
  };
}

