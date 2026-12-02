# PAIGE Cloud — Fully Loaded Cost Comparison (estimates, evidence-based)

## December 2, 2026 · Intelligence ownership investment recommendation

### Actual gross spending and conservative headroom

AWS Cost Explorer read on December 2 for the PAIGE Cloud linked account used unblended cost by charge type. The table excludes credits and refunds and includes any returned taxes and fees. December is estimated accrued usage through December 1 UTC and remains subject to billing lag. Values are in USD before credits.

| Evidence | Amount or observed state |
| --- | ---: |
| November gross, provider reports final | $6.86 |
| December gross accrued as reported, through December 1 UTC | $1.64 |
| AWS December forecast mean | $50.86 |
| AWS December forecast 90% interval | $42.75–$58.98 |
| Conservative base reserve using accrued plus forecast upper bound | $60.62 |
| Illustrative headroom under $425 working plan after that reserve | $364.38 |
| Illustrative headroom under $500 ceiling after that reserve | $439.38 |

The reserve sum may double-count the accrued day because AWS normalized its forecast bucket to the calendar month. The conservative sum is a linked-account screening estimate. Account and regional scope, unresolved commitments and incremental experiment exposure must be reconciled against the aggregate ceiling before dispatch. Global Savings Plans returned no active, queued or payment-pending records. Ohio EC2 and RDS active or pending reservations were empty. The organization policy denied the equivalent Virginia reads, so those commitments remain unverified. The Budgets response returned no visible budget records. Existing pending commitments remain subject to confirmation before dispatch. [Cost Explorer data timing](https://docs.aws.amazon.com/cost-management/latest/userguide/ce-enable.html) · [Owner financial authority](https://linear.app/paigeagentai/issue/ANT-169#comment-c3ff9549-f4f1-4a27-a7f4-2fa423e71f14).

### Portfolio and rights screening

Exact immutable checkpoint IDs below are linked to publisher repository metadata read on December 2. Sizes are decimal GB across listed nonhidden files with published sizes and can include alternate formats or duplicate weights. Use exact selected-file manifests and measured resident memory for deployment. All rows require exact artifact license review and notices, dependency license review, signed source provenance and verified digests before stored admission. Apache 2.0 generally permits commercial use and derivative works subject to the license, notices and applicable third-party rights. CC BY 4.0 requires attribution and change disclosure where applicable. Do not infer dataset rights, customer-data consent, vendor support, training recipes or synthetic voice exclusivity from a model-card label. [Apache 2.0](https://www.apache.org/licenses/LICENSE-2.0) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

| Publisher checkpoint and exact revision | Publisher license label | Listed GB | Decision |
| --- | --- | ---: | --- |
| [Qwen/Qwen3.5-4B](https://huggingface.co/Qwen/Qwen3.5-4B/tree/851bf6e806efd8d0a36b00ddf55e13ccb7b8cd0a) | apache-2.0 | 9.34 | CPU pilot for text-only Sales and Marketing; compare pinned FP/BF16 and a locally derived quantized artifact. |
| [Qwen/Qwen3-Reranker-0.6B](https://huggingface.co/Qwen/Qwen3-Reranker-0.6B/tree/e61197ed45024b0ed8a2d74b80b4d909f1255473) | apache-2.0 | 1.21 | Rerank only a short candidate list and keep only if it improves held-out retrieval quality. |
| [amazon/chronos-2](https://huggingface.co/amazon/chronos-2/tree/29ec3766d36d6f73f0696f85560a422f50e8498c) | apache-2.0 | 0.48 | CPU forecasting candidate against seasonal naïve and conventional forecasting. Deterministic ledger remains authoritative. |
| [Qwen/Qwen3.5-9B](https://huggingface.co/Qwen/Qwen3.5-9B/tree/c202236235762e1c871ad0ccb60c8ee5ba337b9a) | apache-2.0 | 19.33 | Later quality challenger; benchmark memory, context headroom and runtime first. |
| [Qwen/Qwen3-8B](https://huggingface.co/Qwen/Qwen3-8B/tree/b968826d9c46dd6066d109eabc6255188de91218) | apache-2.0 | 16.40 | Legacy text reference; documented Qwen3 CausalLM import architecture. Verify importer compatibility for this exact build. |
| [Qwen/Qwen3-Embedding-0.6B](https://huggingface.co/Qwen/Qwen3-Embedding-0.6B/tree/97b0c614be4d77ee51c0cef4e5f07c00f9eb65b3) | apache-2.0 | 1.21 | CPU retrieval baseline, measure index latency, recall and footprint. |
| [Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign](https://huggingface.co/Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign/tree/5ecdb67327fd37bb2e042aab12ff7391903235d3) | apache-2.0 | 4.52 | Initial synthetic PAIGE voice design. Track design prompt, seed, runtime pin and blinded review. |
| [Qwen/Qwen3-ASR-1.7B](https://huggingface.co/Qwen/Qwen3-ASR-1.7B/tree/7278e1e70fe206f11671096ffdd38061171dd6e5) | apache-2.0 | 4.70 | Escalation comparator only if accuracy gains justify compute. |
| [Qwen/Qwen3-ASR-0.6B](https://huggingface.co/Qwen/Qwen3-ASR-0.6B/tree/5eb144179a02acc5e5ba31e748d22b0cf3e303b0) | apache-2.0 | 1.88 | First speech recognition comparator. Measure word error, pronunciation, accents and latency. |
| [PaddlePaddle/PaddleOCR-VL](https://huggingface.co/PaddlePaddle/PaddleOCR-VL/tree/dae2996584399c9fb7eabfeecf8acd2c7cae95b7) | apache-2.0 | 2.14 | Original OCR comparison; review model code separately before any execution. |
| [Qwen/Qwen3-TTS-12Hz-0.6B-Base](https://huggingface.co/Qwen/Qwen3-TTS-12Hz-0.6B-Base/tree/5d83992436eae1d760afd27aff78a71d676296fc) | apache-2.0 | 2.52 | Smaller voice rendering comparator using an approved synthetic reference only. |
| [Qwen/Qwen3-TTS-12Hz-1.7B-Base](https://huggingface.co/Qwen/Qwen3-TTS-12Hz-1.7B-Base/tree/fd4b254389122332181a7c3db7f27e918eec64e3) | apache-2.0 | 4.54 | Higher-capacity voice rendering comparator after VoiceDesign. |
| [Qwen/Qwen3-Coder-Next](https://huggingface.co/Qwen/Qwen3-Coder-Next/tree/a7fbcb5c0e12d62a448eaa0e260346bf5dcc0feb) | apache-2.0 | 159.38 | Defer large MoE. Total repository size drives disk and memory planning even with fewer active parameters. |
| [black-forest-labs/FLUX.2-klein-4B](https://huggingface.co/black-forest-labs/FLUX.2-klein-4B/tree/e7b7dc27f91deacad38e78976d1f2b499d76a294) | apache-2.0 | 23.74 | Creative inference comparator for Vibe Studio after text/voice. The publisher reports about 13 GB VRAM for this 4B checkpoint. Verify full pipeline residency and 4B licensing. |
| [Wan-AI/Wan2.2-TI2V-5B](https://huggingface.co/Wan-AI/Wan2.2-TI2V-5B/tree/921dbaf3f1674a56f47e83fb80a34bac8a8f203e) | apache-2.0 | 34.20 | Defer. The publisher runbook specifies at least 24 GB VRAM for its example. No operating headroom has been established for the observed Ohio G5 configuration. |
| [google/gemma-4-12B-it](https://huggingface.co/google/gemma-4-12B-it/tree/43c9d014b231474fa7212dbb48a762566c2b255d) | apache-2.0 | 23.95 | Later quality challenger; publisher lists unified multimodal architecture. Size and runtime raise launch cost. |
| [google/gemma-4-12B](https://huggingface.co/google/gemma-4-12B/tree/1a2c7729392586f5ecddae8807ee2ef741eabb9a) | apache-2.0 | 23.95 | Later adaptation comparison, conditional on rights and actual training stack support. |
| [Qwen/Qwen3.5-4B-Base](https://huggingface.co/Qwen/Qwen3.5-4B-Base/tree/1001bb4d826a52d1f399e183466143f4da7b741b) | apache-2.0 | 9.34 | Later adaptation candidate after held-out proof and separately authorized training. |
| [Qwen/Qwen3.6-27B](https://huggingface.co/Qwen/Qwen3.6-27B/tree/1cda14dd71a3f47115850eb790f416f165da1cb5) | apache-2.0 | 55.59 | Newer larger challenger for engineering only after a measured small-model gap. |
| [PaddlePaddle/PaddleOCR-VL-1.5](https://huggingface.co/PaddlePaddle/PaddleOCR-VL-1.5/tree/1e5216083435c7851caad5d691ef55aab81b5949) | apache-2.0 | 1.93 | Intermediate comparison if needed for repeatability. |
| [black-forest-labs/FLUX.2-klein-base-4B](https://huggingface.co/black-forest-labs/FLUX.2-klein-base-4B/tree/a3b4f4849157f664bdbc776fd7453c2783562f4d) | apache-2.0 | 23.74 | Trainable creative candidate after distinct authorization and dataset gating. |
| [PaddlePaddle/PaddleOCR-VL-1.6](https://huggingface.co/PaddlePaddle/PaddleOCR-VL-1.6/tree/132c45f52c0a26ed5a6b2f6bd8e3985794cc27dd) | apache-2.0 | 1.93 | Newer OCR challenger for Folio tables, layout and difficult scans. Keep native document composition independent. |
| [nvidia/parakeet-tdt-0.6b-v2](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v2/tree/c00e38779b028d48624b08ab3d9909952db43901) | cc-by-4.0 | 2.47 | Alternative published speech recognition checkpoint. Apply attribution and verify exact artifact terms. |

Silero VAD is a CPU candidate. The repository has an MIT license, but the v6.2.3 weight-specific metadata needs reconciliation. Pin exact bytes and commercial terms before selecting it. Compare AWS Transcribe and Polly using approved synthetic samples and the same quality and successful-outcome denominator. Managed speech would be a separate paid/provider decision. [Silero license](https://github.com/snakers4/silero-vad/blob/master/LICENSE) · [Weight-specific discussion](https://github.com/snakers4/silero-vad/discussions/817) · [Transcribe pricing](https://aws.amazon.com/transcribe/pricing/) · [Polly pricing](https://aws.amazon.com/polly/pricing/).

### Bounded decision for the Owner

Approve **Phase A only** if desired. It comprises read-only publisher artifact acquisition into an isolated AWS qualification scope, one Ohio Linux m7i.2xlarge instance with 8 vCPU and 32 GiB, at most 4 billed instance-hours, at most 25 GB of S3 artifacts/outputs for seven days, synthetic or company-cleared fixture material, and a $10 gross workload cap inclusive of supporting services. Current Ohio AWS Price List rate is $0.4032/h (SKU 84VYQC8KRPWCNR4U), or $1.61 compute at the time limit. The 25 GB one-month S3 Standard sensitivity is about $0.58 at $0.023/GB-month, before versions, requests or transfer. The cap reserves room for encrypted temporary EBS, logs, transfer and applicable tax. Terminate the instance on success, failure or deadline and independently verify deletion of disposable storage and absence of other billable job resources. Reconcile retained versions, logs and delayed charges. No public endpoint, training, customer data, external inference or production routing is included. Current Standard quota is 16 vCPU for the group and remaining regional capacity must be rechecked at admission. [S3 pricing](https://aws.amazon.com/s3/pricing/) · [EC2 on-demand pricing](https://aws.amazon.com/ec2/pricing/on-demand/).

Begin with exact Qwen3.5-4B text, Qwen3 Embedding and Reranker as a focused optional retrieval comparison within the same bounds. Convert from the verified upstream artifact using a compatible, pinned runtime only if reproducing conversion fits the compute and artifact ceiling. First estimate cold load and representativeness on CPU. Record render/timeout/failure outcomes fairly. Validate quantized output against the matching source model before any production adoption. Keep the 4B base checkpoint and adaptation work deferred. Test hardware and runtime flags for the intended context and concurrency. Weight size alone does not establish runnable capacity.

**Phase B proposal, separately reserved.** Ohio g5.xlarge has a provider-reported A10G with 22,888 MiB exposed memory and 4 vCPU. Price List returned $1.006/h (SKU 7DSWD9TUGHZ9KJB4), or $8.05 for up to eight hours. The live regional On-Demand G/VT quota is zero. A separately authorized minimum 4-vCPU quota request and separately authorized single-instance experiment would be required. Consider a $20 gross maximum including storage, logs, transfer, teardown and uncertainty, only after Phase A evidence and capacity/financial checks. Run workloads sequentially. Measure first-token and first-audio latency, GPU memory, batch fill, throughput and full successful-outcome costs. Defer training and always-on capacity until demand, rights and held-out evidence justify a separate scoped decision. [EC2 G5](https://aws.amazon.com/ec2/instance-types/g5/).

### Custody, execution and economics

- Use versioned, encrypted S3 for approved manifests, exact weights, adapters, dataset-rights metadata, eval-set IDs and receipts. Store checksum, source revision, license/NOTICE, runtime/image and base-delta lineage. Tag reservations and usage to organization, customer/application, service and job. Shared and unallocated costs retain explicit attribution.
- Use an ordinary private EC2 job for first measurement with one worker, one reservation and a termination watchdog independent of the job. AWS Batch with minimum capacity zero is a candidate once queues and teardown are proven. SageMaker Training or Processing can provide bounded jobs where the exact runtime and quotas fit. Async inference may scale to zero where cold latency is acceptable. Bedrock Custom Model Import has a supported architecture list, excludes embeddings and does not establish support for Qwen3.5 or Gemma 4 unified, speech, OCR or video. Use exact package/architecture proof for any managed path. [Batch environments](https://docs.aws.amazon.com/batch/latest/userguide/compute_environments.html) · [SageMaker async scaling](https://docs.aws.amazon.com/sagemaker/latest/dg/async-inference-autoscale.html) · [Bedrock import](https://docs.aws.amazon.com/bedrock/latest/userguide/model-customization-import-model.html).
- Original Model Fabric remains the router. Original Evals and Intelligence own held-out quality and outcome improvement. Original Trust and Spine govern current authority, Harness/Work/Orchestration hold exact scoped execution and Rail records outcomes. Use atomic existing spend reservations, time and quota limits, conservative exceptions, verified completion and reconciliation. Keep billing calculations deterministic. Revoke access and retire or restore an immutable previously approved model version. Preserve Ask PAIGE openrouter/free-only, OmniRoute desktop-only and no direct frontier routing.
- Separate model registration, stored artifacts, manual jobs, demand activation, schedules, warm capacity and autoscaling. Before any new workload, reconcile gross actual costs, forecast and observed commitments, then reserve the worst-case incremental exposure without double counting. Hold any discretionary admission whose projected aggregate gross would breach $500. At $250 review consumption, at $375 reconcile obligations, at $425 hold nonessential workloads, at $475 restrict and escalate, and at $500 add no discretionary commitments. Retain the $75 protected contingency, earlier review horizon and narrower workload caps. Budget signals never replace admission controls or essential-service safeguards.
- Later LoRA/QLoRA requires exact base/compiler/target-module compatibility, separately approved compute, a rights-reviewed versioned training set, isolated holdout, reproducibility, quality and regression gates, separately approved promotion and verified rollback. Customer operational evidence remains governed and requires explicit rights before any training. Overwrite of production weights is out of scope.
- Sales: qualify grounded lead/meeting summaries and suggested next actions against structured truth, grounded assertions and applicable consent. Marketing: qualify brief-to-variant output, brand alignment, claim evidence, review effort and handoff from Vibe Studio origination to campaign execution. Use the same held-out fixtures, approved baseline, blind rubric and task success definition across models. For initial qualification propose at least 30 synthetic cases per text task, exact golden records for factual fields, zero high-impact unsupported claims or unauthorized actions and human acceptance against the same blind rubric. Record exact scored denominators and failed attempts. Measure human edit time against the baseline as the primary value metric.
- Voice: design an original warm, composed, professionally conversational feminine PAIGE voice. Keep synthetic design assets, consent/use rights, pronunciation, approved references, model/runtime versions and controlled expressions in corporate custody. First screen ASR accuracy, listening consistency, pronunciation and text fallback, then benchmark streamed first audio and interruption at p95 against approved baseline. Test executive, conversational, engineering, marketing, education and critical alerts. General-purpose customer speech uses separate brand identities. No identifiable imitation or exclusivity assumption.
- Preserve PAIGE Agent AI's COO workflows and Vibe Studio origination, Ask PAIGE's existing inference and surface controls, Folio's deterministic math and native composition, and PAIGE Intelligence's eval and improvement ownership. Cloud provides equivalent qualified contracts to first-party and external customers. Keep Maps/Secure spatial and anomaly use cases at architecture compatibility until their own outcomes qualify.
- Compare cost per verified successful outcome as gross compute, warm/idle, failed attempts, storage, network, evaluation and attributable support divided by successful outcomes. Report quality, latency, utilization, cohort retention and per-customer/application contribution separately. At a $97 monthly hypothesis, 70–80% contribution implies variable cost at most $29.10–$19.40 respectively before any pricing decision. Model adoption and allowed consumption should prioritize included ordinary assistance and transparent metering for intensive runs. Prefer owner-hosted routes only with equivalent policy, verified quality and cost advantage.

### Living champion–challenger record

The 23 original checkpoints are the December 2 research baseline. Before each new investment decision and after a material change in model release, licensing, runtime, hardware, pricing or workload, search independent publishers and non-model methods. Add a dated decision with exact revision, source and artifact hashes, commercial and derivative terms, dependency licenses, product alignment, quality and fully loaded cost per verified successful outcome. Track measured outcomes, hypotheses, held decisions, and provenance distinctly. Publisher file sizes below are metadata, not benchmark results or deployment memory.

Use the current qualified version-pinned production route as champion where one exists. PAIGE Intelligence and Evals own consistent, frozen representative datasets, independent quality reviews and evaluation evidence. Original Model Fabric consumes authorized route pins and keeps fallback and rollback to exact previous artifacts. Compare alongside a rule-based or conventional baseline where possible. Match settings and hardware during controlled comparisons, publish failed cases and uncertainty, and preserve data rights. Hold a challenger when it loses on material quality, security, economics or recoverability. Promotion and retirement require the applicable scope and authorization.

**December 2, 2026 · Next research round.** These candidates are screened only for possible future work. The current $10 Phase A remains the approved Ohio Qwen3.5-4B comparison.

| Publisher revision | Publisher license label | Listed GB | Hypothesis to test |
| --- | --- | ---: | --- |
| [ibm-granite/granite-4.2-3b](https://huggingface.co/ibm-granite/granite-4.2-3b/tree/4e9c275e232f10211ec88644d106a1f6a1b60e06) | apache-2.0 | 7.33 | First future text challenger. Compare structured correctness and latency with thinking disabled and time limit fixed. |
| [ibm-granite/granite-4.2-3b-GGUF](https://huggingface.co/ibm-granite/granite-4.2-3b-GGUF/tree/c40945d71cd90f249a56985e8155551a9188dc30) | apache-2.0 | 40.51 | Later exact IBM Q4_K_M and Q5_K_M files. Compare against its own baseline as well as the qualified incumbent. |
| [ibm-granite/granite-4.1-3b-base](https://huggingface.co/ibm-granite/granite-4.1-3b-base/tree/dacb9cb9157bec98e99b09f285c92a4d58405c96) | apache-2.0 | 6.82 | Potential trainable comparator. Test rights, dataset fitness and adaptation cost separately. |
| [google/gemma-4-E4B-it](https://huggingface.co/google/gemma-4-E4B-it/tree/4ecc2ba63bcac23ba4a767fc87025b1450f84c9c) | apache-2.0 | 16.02 | Multimodal challenger where weaker text-only alternatives lack required capabilities. The full package raises custody cost. |
| [HuggingFaceTB/SmolLM3-3B](https://huggingface.co/HuggingFaceTB/SmolLM3-3B/tree/a07cc9a04f16550a088caea529712d1d335b0ac1) | apache-2.0 | 6.17 | Compact independent text reference and benchmark comparator. |
| [mistralai/Ministral-3-3B-Instruct-2512](https://huggingface.co/mistralai/Ministral-3-3B-Instruct-2512/tree/d07744a1b69c36ce86636d90ac03c7ca710d40d4) | apache-2.0 | 9.38 | Independent instruction and multilingual challenger. The package size is comparable to Qwen3.5-4B, so measure before pricing in a savings claim. |
| [ibm-granite/granite-4.0-h-micro](https://huggingface.co/ibm-granite/granite-4.0-h-micro/tree/d5f01a3ea75f088947be3aae039f4ad52837dfde) | apache-2.0 | 6.39 | Hybrid small text comparator if the target CPU runtime supports its architecture. |
| [sentence-transformers/all-MiniLM-L6-v2](https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2/tree/1110a243fdf4706b3f48f1d95db1a4f5529b4d41) | apache-2.0 | 0.98 | Small English CPU retrieval challenger. Match segment length and embedding dimensions to the product before comparison. |
| [hexgrad/Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M/tree/f3ff3571791e39611d31c381e3a41a3af07b4987) | apache-2.0 | 0.36 | Future small TTS rendering comparator only. Review voice artifacts and commercial branding rights independently. |
| [moonshine-ai/moonshine-tiny](https://huggingface.co/moonshine-ai/moonshine-tiny/tree/390624ed33d594443aa4aa221f5b9f283b545b5a) | mit | 0.11 | Future CPU speech-recognition comparator. Compare domain vocabulary, word error rate and interruption responsiveness. |
| [Snowflake/snowflake-arctic-embed-m-v2.0](https://huggingface.co/Snowflake/snowflake-arctic-embed-m-v2.0/tree/95c2741480856aa9666782eb4afe11959938017f) | apache-2.0 | 6.14 | Multilingual retrieval challenger where smaller English baselines are insufficient. |

The exact IBM GGUF repository contains multiple files. Only the selected file counts toward a future artifact estimate. Published selected-file metadata:

- `granite-4.2-3b-Q4_K_M.gguf` · 2.24 GB · published SHA-256 `e0406663965846ae22a403456eb826ccce5f450840491f71952f18a7cb78e7d5`.
- `granite-4.2-3b-Q5_K_M.gguf` · 2.61 GB · published SHA-256 `982e797413f842329266a00c2a85ce540bb5c1b65ac4646276bfb9d2886c5efe`.

Compare the same digest-pinned original model under BF16 and GGUF Q4_K_M/Q5_K_M on a compatible CPU runtime. Record tokenizer, chat template and artifact conversion lineage. Check higher-precision or calibration only when residual quality requires it. For an authorized future adaptation, compare retrieval and prompt refinement first, then parameter-efficient training such as LoRA/QLoRA on an eligible base with separate test data and measured training and ongoing cost. Evaluate short-lived private EC2, CPU architectures and AWS Batch scale-to-zero as new decisions when actual runtime and availability evidence support them. [IBM Granite 4.2](https://research.ibm.com/blog/introducing-granite-4-2) · [Mistral Ministral 3](https://docs.mistral.ai/models/ministral-3-3b) · [llama.cpp quantization](https://github.com/ggml-org/llama.cpp/blob/master/tools/quantize/README.md).

For controlled Sales and Marketing schemas, the no-model parser and template passed all 60 synthetic cases and 300 structured fields locally. That result establishes a structured reference for these fixtures. Judge language quality, unsupported claims, human edit effort and verified completed outcomes separately before assigning commercial value. Compare lexical retrieval before learned embeddings, simple calibrated classifiers for routing, seasonal naïve or other conventional forecasts where representative, and native calculations for financially authoritative fields. Keep distinct comparison sets for future customer NLP, retrieval and speech work.

### Application entrepreneur experience benchmarks

| Source | Experience to qualify in PAIGE Cloud |
| --- | --- |
| [Northflank](https://northflank.com/docs/v1/application/getting-started/set-up-environments) | Reusable isolated preview and promotion template with explicit cleanup and receipts. |
| [Railway](https://docs.railway.com/templates) | One-click template to registered scoped project. Measure setup time and portability before a marketplace. |
| [Vercel](https://vercel.com/docs/instant-rollback) | Eligible immutable release history, clearly scoped promotion/rollback with independent serving evidence. |
| [Cloudflare Workers for Platforms](https://developers.cloudflare.com/cloudflare-for-platforms/workers-for-platforms/) | Customer-isolated execution by default with project-level attribution and quotas. |
| [Supabase Auth](https://supabase.com/docs/guides/auth) | Person and application onboarding with scoped data authorization and observable denial. |
| [AWS Bedrock AgentCore](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/what-is-bedrock-agentcore.html) | Runtime isolation and observable agent lifecycle. Evaluate provider adapters against original PAIGE authority. |
| [LangSmith](https://docs.langchain.com/langsmith/evaluation) | Reproducible eval datasets and run comparisons through original Evals and Rail. |
| [Microsoft Foundry](https://learn.microsoft.com/en-us/azure/foundry/what-is-foundry) | Capability catalog and shared model lifecycle with governed promotion. |
| [Google Cloud Agent Platform](https://docs.cloud.google.com/gemini-enterprise-agent-platform/scale) | Distinct managed deployment, operation and scale controls for agent workloads. |
| [Palantir Ontology](https://www.palantir.com/docs/foundry/ontology/overview) | Link authoritative objects, actions and evidence without losing customer data ownership. |
| [Lovable partner ecosystem](https://lovable.dev/partners) | Benchmark partner discovery and skills-to-project onboarding as commercial experience only. |

Apply these lessons to client handoff, rotating grants, portability and per-application cost measurement. Adopt measured workflow improvements through the existing seven service families. Partner terms, Academy launch, marketplace and offer pricing remain separate decisions.

## Cloud-first, reuse-first AWS intelligence and economics

**Decision.** Prioritize PAIGE-owned DevOps on AWS primitives. Run routine work deterministically, add canonical Model Fabric inference only for measured improvement, and qualify AWS specialists selectively. Cloud owns infrastructure services while PAIGE Agent AI's existing source and tests supply reusable IP and compatibility evidence. The original systems keep their authoritative implementations and writers. Cloud Engineering now leads shared foundational development, and Product Engineering retains business Experiences. This historical assessment used the earlier $150/month gross development envelope. Use the current [Owner spending authority and capacity criteria](02-architecture.md#capital-efficiency-and-elastic-capacity) for new decisions. Service activation, inference providers and infrastructure spending follow their existing approval requirements.

### Foundation and ownership

Reviewed [PAIGE Agent AI `79e2f303`](https://github.com/Paige-Agent-AI/Paige-Agent-AI/tree/79e2f303e41662af2a8e7c3027ec4189127727d5). Inspectable foundations include Trust's `workspace-authority.ts` and MCP authority; Spine's pure `governedExecution.ts` and `action-risk.ts`; the Work/Harness durable envelope migration `20270417000000_paige_durable_work_envelope.sql`; the single Orchestration claim in `paige-orchestration/dispatch-claim.ts`; Vault custody; Rail's `mcp-gateway/rail-receipt.ts`; native MCP, Action Bus effects, Model Fabric, session memory, and the Intelligence gate at `eval/gate.ts`. Use their authority, execution, knowledge/skills, and evidence semantics. The Cloud observation adapter packages the original Spine decision and supplies verified Cognito and PostgreSQL scope. Cloud actor and Agent AI tenant IDs require an explicit mapping before any cross-product delegation. Existing ownership and all BR/GR anchors remain in [ANT-147](https://linear.app/paigeagentai/issue/ANT-147) and the [Cloud architecture record](02-architecture.md).

### Candidate decisions

Effort is a planning range in engineer-days for a bounded first integration and maintenance days per month in parentheses. For illustration use $600/engineer-day in internal development expense. Hosted engines trade some initial engineering for recurring rates, contract dependency and integration ownership. Only the PAIGE Lambda inspection has live comparative baseline evidence. Hypothetical costs below exclude free tiers, credits and temporary discounts.

| Candidate / original PAIGE owner | AWS-managed option and public gross rate | PAIGE-owned, hybrid and open-source options | Recommendation and effort |
| --- | --- | --- | --- |
| AgentCore Runtime v1/v2 / Work, Harness, Orchestration | MicroVM v1 $0.0895/vCPU-h and $0.00945/GB-h. v2 on-demand $0.1276 and $0.0169. Idle session memory, storage and egress can accrue cost. Managed instances add a fee to EC2 (AWS example 12%). | PAIGE Work leases on Lambda for short deterministic tasks, ECS/Fargate for longer jobs and ECS/EC2 when measured saturation warrants. Firecracker is a possible Apache-2.0 isolation primitive with substantial host hardening and support. | Adopt Lambda, adapt Fargate where warranted, defer AgentCore. Managed adapter 5–12 (1–3); qualified owned leased fleet 25–60 (4–10). |
| AgentCore Browser / Cloud, Trust, Skills | $0.0895/vCPU-h and $0.00945/GB-h. A 45s, 1 vCPU/0.75 GB session is $0.00121 before recording, data and egress. | Owned browser capability on isolated Fargate with Playwright (Apache-2.0) is a lower-cost comparator. Bound target access, session credentials, evidence retention, time and network egress. A browser process alone is insufficient tenant isolation. | Defer managed Browser until a matched task warrants it. Managed wrapper 8–20 (2–5); isolated worker 20–45 (4–10). |
| AgentCore Code Interpreter / Work, Harness, Vault | Same active CPU/memory rates. 20s at 0.5 vCPU/0.5 GB is $0.000275 before data and logs. | Use deterministic Lambda for approved functions. Unknown code requires disposable workers, qualified sandbox isolation, output and filesystem bounds, dependency review, and egress restrictions. Evaluate Fargate/EC2 and vetted open-source tooling then. | Adopt deterministic functions now. Defer arbitrary-code service. Managed wrapper 8–20 (2–5); owned sandbox 25–60 (4–12). |
| AgentCore Gateway / native MCP, Spine, Vault | $0.005/1k invokes, $0.025/1k searches, $0.02/100 indexed tools per month, plus connected tools and optional Policy. | Preserve PAIGE's endpoint grants, token custody and receipts. Consider an AWS adapter behind existing MCP. Open MCP SDK is transport, with authority still in Trust. | Reject replacement; defer a narrow adapter, 5–12 (1–3). |
| AgentCore Harness / Work, Harness, Orchestration | Meter underlying Runtime, inference, memory and tools. Managed Harness owns parts of the agent loop. | Keep PAIGE's Work envelope, grant, execution fence and unknown-effect reconciliation. Step Functions can run provider plumbing under an existing lease. Strands could supply SDK utilities without owning orchestration. | Reject as PAIGE Harness; selective provider integration 8–20 (2–4) if justified. |
| AgentCore Memory / Knowledge, Memory, Vault | Short-term $1/GB ingest, $0.20/GB retrieved and $0.10/GB-month. Built-in long-term $0.75/1k records-month and $0.50/1k retrievals. | Keep scope, record ACL and extraction Work under original owners. PostgreSQL/S3 are replaceable infrastructure. Preserve revocation, deletion, provenance and restore. | Defer managed memory. Scoped owned extension 10–25 (2–5). |
| AgentCore Identity and Policy / Trust, Vault | Identity $0.010/1k separately billed non-AWS credential requests. Policy $0.000025/authorization and $0.13/1k tokens where applicable. | IAM, Cognito, KMS and Secrets Manager serve existing authority. Cedar is a possible policy primitive only with original Trust conformance, scope and expiry proof. | Adopt primitives, reject Trust/Vault replacement. Narrow policy integration 6–18 (1–4). |
| AgentCore Evaluations / Intelligence, Model Fabric | Built-in online evals $2.40/M input and $12/M output tokens. Custom $1.50/1k plus model charges. | Use owner-controlled evaluation over typed deterministic evidence. OpenTelemetry can provide portable telemetry. An offline comparator can add evidence without taking ownership. | Adopt native verification, defer managed evals. Comparator 6–16 (1–4). |
| AWS DevOps Agent / Cloud, Trust, Work, Intelligence | $0.0083 active agent-second ($29.88/h). Eight minutes is $3.984 plus telemetry, with cumulative charges for parallel activity. | Build native scoped observations and deterministic diagnosis from release, CloudWatch and recovery evidence. Extend through original Work and PAIGE Intelligence; compare escalation only for unresolved cases. | Prioritize hybrid PAIGE-owned DevOps. First diagnostics 10–25 (2–6). Defer optional engineering-only specialist, adapter 5–15 (1–3). |
| AWS Security Agent / Continuum / Trust, Secure, Intelligence | Penetration-test tariff $50/task-hour and minimum selectable cap 20 hours, up to $1,000 gross exposure at the smallest cap. Preview design and code review lack durable post-preview prices. | Apply passive IAM/source/dependency assessment and existing evidence ownership. Trivy and CodeQL are safety-review candidates with applicable license checks. Independent qualified human review remains appropriate for material risks. | Reject for this pilot and as always-on COGS. Owned passive controls 8–20 (2–5). |
| AWS Transform / original source and release owners | Custom $0.035/agent-minute. 20 active minutes is $0.70; 2,800 would be $98 at custom rate. Builds, revalidation and migration effects are additional. | Use codemods such as jscodeshift, test budgets, independent review, and exact immutable rollback under original owners. An AWS specialist can be assessed for one-off modernization. | Defer to specifically authorized internal jobs. Codemod contract 5–15 (1–3). |
| Agent Toolkit, Skills and AWS MCP / Skills, native MCP, Cloud | Toolkit lists no separate charge. Authenticated tools still incur AWS resource and inference usage. | Adopt primary docs and qualified versioned engineering skills. Use direct scoped SDK reads for product operations. Source review and applicable licensing precede redistributing skills. | Adopt engineering references; defer connected AWS MCP in the product. Engineering bundle 2–6 (1–2). |

**Compute sensitivities.** Ohio Lambda Arm base $0.0000133334/GB-s and $0.20/M invokes; 128 MiB for 0.843 seconds averages $0.00000161 including request. Fargate Arm Ohio $0.03238/vCPU-h plus $0.00356/GB-h; a 1 vCPU/2 GB task billed one minute is $0.000658 and a 0.5 vCPU/1 GB task is $0.000329. Include pull time, log/egress and warm capacity. Ohio EC2 `t4g.small` $0.0168/h or $12.26/730 h before EBS, network, redundancy and maintenance. Step Functions Standard worked-example price $0.000025/transition or $0.00015 for six steps; verify regional rates at purchase. Express has a different request/duration and delivery model. Use AWS SDK, CloudWatch, PostgreSQL, S3, IAM, Cognito and KMS as technical primitives, not additional intelligence engines.

Public sources and Ohio Price List cross-checks: [AgentCore rates](https://aws.amazon.com/bedrock/agentcore/pricing/) · [AgentCore Harness metering](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/harness-operations.html) · [AgentCore regional matrix](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/agentcore-regions.html) · [AWS DevOps](https://aws.amazon.com/devops-agent/pricing/) · [Continuum](https://aws.amazon.com/continuum/pricing/) · [Transform](https://aws.amazon.com/transform/pricing/) · [Toolkit](https://docs.aws.amazon.com/agent-toolkit/latest/userguide/what-is-agent-toolkit.html) · [Lambda](https://aws.amazon.com/lambda/pricing/) · [Fargate](https://aws.amazon.com/fargate/pricing/) · [Step Functions](https://aws.amazon.com/step-functions/pricing/).

### Gross monthly scenarios

Assumptions for a prelaunch sensitivity analysis. No price or forecast has been adopted. Plan token sensitivity is 2,000 input and 500 output tokens at $0.80/M and $3.20/M respectively, or $0.0032 per attempt. Model routing stays with Model Fabric. Attempts capture failed runs, retries and parallel activity; a valid outcome needs independent evidence.

| Scenario | Inspections / plans / browser / code / specialist incidents per active customer | Attempts / verified success | Storage / logs / egress GB | Support and recovery reserve/customer |
| --- | --- | --- | --- | --- |
| Light | 40 / 1 / 0 / 0 / 0.01 | 1.03× / 99% | 0.2 / 0.02 / 0.02 | $0.05 |
| Typical | 240 / 12 / 4 / 3 / 0.05 | 1.12× / 98% | 1 / 0.12 / 0.20 | $0.15 |
| Heavy | 1,200 / 48 / 24 / 24 / 0.20 | 1.30× / 95% | 5 / 0.60 / 1 | $0.45 |
| Peak | 3,600 / 150 / 90 / 72 / 0.50 | 1.65× / 90% | 15 / 2.4 / 4 | $1.50 |

Marginal = attempts × (inspections × $0.000012 + plans × ($0.00010 infrastructure + $0.00320 inference) + browser × $0.00066 + code × $0.00036) + storage GB × $0.023 + log GB × $0.50 + egress GB × $0.09. The per-inspection and plan infrastructure add-ons are scenario inputs, including request/data work, pending end-to-end metering. Shared costs are modeled ($84/$200/$850/$5,800) for writer capacity, idle serving capacity, HA/recovery and shared network. Support at $90/h gives $0.15 per customer for 10 minutes per 100 customers. Additional maintenance, labor, tax, payments and company overhead need finance inputs before a price or margin claim.

| Active customers | Usage | Marginal | Shared AWS | Support/recovery | Owned/hybrid COGS | $/verified outcome | Selective AWS DevOps add-on | AWS DevOps for every plan |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | Light | 0.02 | 84.00 | 0.05 | 84.07 | 2.07121 | 0.05 | 4.10 |
| 1 | Typical | 0.15 | 84.00 | 0.15 | 84.30 | 0.34136 | 0.25 | 53.54 |
| 1 | Heavy | 0.76 | 84.00 | 0.45 | 85.21 | 0.07187 | 1.00 | 248.60 |
| 1 | Peak | 2.93 | 84.00 | 1.50 | 88.43 | 0.02620 | 2.49 | 986.04 |
| 100 | Light | 2.03 | 200.00 | 5.00 | 207.03 | 0.05101 | 4.98 | 410.35 |
| 100 | Typical | 15.27 | 200.00 | 15.00 | 230.27 | 0.00932 | 24.90 | 5,354.50 |
| 100 | Heavy | 76.15 | 200.00 | 45.00 | 321.15 | 0.00271 | 99.60 | 24,860.16 |
| 100 | Peak | 293.38 | 200.00 | 150.00 | 643.38 | 0.00191 | 249.00 | 98,604.00 |
| 1,000 | Light | 20.29 | 850.00 | 50.00 | 920.29 | 0.02267 | 49.80 | 4,103.52 |
| 1,000 | Typical | 152.74 | 850.00 | 150.00 | 1,152.74 | 0.00467 | 249.00 | 53,544.96 |
| 1,000 | Heavy | 761.46 | 850.00 | 450.00 | 2,061.46 | 0.00174 | 996.00 | 248,601.60 |
| 1,000 | Peak | 2,933.81 | 850.00 | 1,500.00 | 5,283.81 | 0.00157 | 2,490.00 | 986,040.00 |
| 10,000 | Light | 202.93 | 5,800.00 | 500.00 | 6,502.93 | 0.01602 | 498.00 | 41,035.20 |
| 10,000 | Typical | 1,527.44 | 5,800.00 | 1,500.00 | 8,827.44 | 0.00357 | 2,490.00 | 535,449.60 |
| 10,000 | Heavy | 7,614.64 | 5,800.00 | 4,500.00 | 17,914.64 | 0.00151 | 9,960.00 | 2,486,016.00 |
| 10,000 | Peak | 29,338.08 | 5,800.00 | 15,000.00 | 50,138.08 | 0.00149 | 24,900.00 | 9,860,400.00 |

USD/month. Verified outcome denominator = (inspections + plans) × customers × scenario yield. Selective specialist = incidents × 1.25 attempts × 480 active seconds × $0.0083 × customers. The final column represents every assisted plan at that AWS duration and the scenario multiplier. At replacement subtract displaced per-plan costs and add attributed specialist telemetry and review. This is a spend sensitivity, and differences in verified quality and latency remain unmeasured. To compare each candidate across all 16 cases, multiply its unit rate by the relevant same-column quantity, customer count and attempt factor, then subtract only the displaced path. Identity/Gateway use actual tokens or authorizations, memory uses actual bytes and retrievals, and specialist setup, security and transformation spend remain separately attributable engineering expenses.

The following monthly USD figures price comparable managed components before replacing their owned counterparts. Runtime assumes one CPU-s and GB-s per inspection, three CPU-s and ten GB-s per plan. Tools keep the same browser and code durations from the candidate table. Gateway/Policy assumes two calls and one authorization per inspection or plan, plus a search for 10% of plans. Memory assumes 2 KB ingested and 4 KB retrieved, each billed at AWS's 12 KB minimum for one event, 2 KB active storage, 0.2 long-term records and one long-term retrieval per plan. Managed evaluation assumes 2,000 input and 500 output tokens on each plan. Multiply each count by the same scenario attempt factor. Harness consumes the applicable Runtime, tools and memory columns plus inference. Add outbound Identity at $0.00001 per independently charged credential request. The Step Functions column uses six Standard transitions per inspection or plan. AWS Security Agent/Continuum and Transform are optional internal jobs with zero assumed customer usage.

| Customers | Usage | Runtime v1 | Runtime v2 | Browser + interpreter | Gateway + Policy | Memory | Eval | Step Functions |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | Light | 0.001 | 0.002 | 0.000 | 0.001 | 0.001 | 0.011 | 0.006 |
| 1 | Typical | 0.009 | 0.013 | 0.006 | 0.010 | 0.009 | 0.145 | 0.042 |
| 1 | Heavy | 0.049 | 0.072 | 0.046 | 0.057 | 0.041 | 0.674 | 0.243 |
| 1 | Peak | 0.188 | 0.276 | 0.212 | 0.217 | 0.164 | 2.673 | 0.928 |
| 100 | Light | 0.124 | 0.181 | 0.000 | 0.148 | 0.068 | 1.112 | 0.633 |
| 100 | Typical | 0.874 | 1.285 | 0.633 | 0.991 | 0.893 | 14.515 | 4.234 |
| 100 | Heavy | 4.917 | 7.218 | 4.624 | 5.694 | 4.147 | 67.392 | 24.336 |
| 100 | Peak | 18.822 | 27.636 | 21.194 | 21.718 | 16.449 | 267.300 | 92.812 |
| 1,000 | Light | 1.236 | 1.812 | 0.000 | 1.481 | 0.685 | 11.124 | 6.334 |
| 1,000 | Typical | 8.743 | 12.849 | 6.332 | 9.912 | 8.932 | 145.152 | 42.336 |
| 1,000 | Heavy | 49.170 | 72.181 | 46.245 | 56.940 | 41.471 | 673.920 | 243.360 |
| 1,000 | Peak | 188.224 | 276.361 | 211.944 | 217.181 | 164.489 | 2,673.000 | 928.125 |
| 10,000 | Light | 12.363 | 18.116 | 0.000 | 14.806 | 6.845 | 111.240 | 63.345 |
| 10,000 | Typical | 87.435 | 128.494 | 63.324 | 99.120 | 89.322 | 1,451.520 | 423.360 |
| 10,000 | Heavy | 491.703 | 721.812 | 462.448 | 569.400 | 414.710 | 6,739.200 | 2,433.600 |
| 10,000 | Peak | 1,882.237 | 2,763.613 | 2,119.440 | 2,171.813 | 1,644.885 | 26,730.000 | 9,281.250 |

### Qualification and economic controls

1. Reuse the same oracle across eligible alternatives: healthy A and B, exact retained A, provider unreachable, stale/wrong scope and source, revoked access, and an ambiguous accepted invocation. Add a bounded non-mutating incident report for intelligence comparators. Verify outcome, latency p50/p95, false health/refusals, retries, reliability, metered price and operator time. [A→B→A](https://linear.app/paigeagentai/issue/ANT-176#comment-545cd468-1d32-4d92-8ec2-031211cee11a) has 3 real healthy results, 2,529 billed ms at 128 MiB, and about $0.000024 for the measured lifecycle operations. The [live governed observation](https://linear.app/paigeagentai/issue/ANT-176#comment-5427db3b-5814-4ede-9cfa-3a85a552472d) recorded a browser sample of 1,907 ms and a direct IAM sample of 558 ms on the same version. Workload-only AWS Lambda plus one S3 GET were $0.000002255 and $0.000000878 respectively. These are single samples with different warm state and path overhead. They establish neither an end-to-end cost nor p95. Peer compute and managed specialist benchmarks remain unrun.
2. Existing Cloud scoped inspection is deterministic, uses the original Spine decision before provider work, and reserves a single attempt for the active organization. The private limit is one per 30 seconds and 24 per UTC day. A single invoke, client deadline, worker timeout and retained capacity charge for failures make stopping enforceable. At the modeled rate it is $0.00893 per tenant for 31 days at that cap, plus shared services. Actual metering is required for economic acceptance. No automatic recovery or model call.
3. Extend the operating loop through current Trust claims, Spine decisions, Work/Harness leases and bounded effects, Orchestration dispatch and reconciliation, Rail receipts and Intelligence evaluation. A later budget reserves gross usage before dispatch, with enforced token/workload/concurrency limits, cancellation, expiry and reconciled provider actuals. Treat unknown outcomes as unresolved and avoid blind replay. Forecast credits and net separately. Billing alerts support this path; the admission and worker limits enforce it.
4. Check specific feature/version/region and quotas, data classification, export, subprocessors, retention/deletion, release and licensing terms. AgentCore publishes Ohio support for core tools and Harness; check each platform version before any use. Some AWS AI services process prompts outside their control region, and product-specific data terms apply. Embedded commercial rights and support terms require separate qualification. Review pinned open-source licenses, notices, dependencies and redistribution. Preserve the deterministic recovery path. [AWS terms](https://aws.amazon.com/service-terms/) · [DevOps Agent data protection](https://docs.aws.amazon.com/devopsagent/latest/userguide/aws-devops-agent-security.html).

## Historical hosting comparison

The original VPS and Vercel-era comparison is retained as historical evidence. Current serving and migration direction is in [ANT-169](https://linear.app/paigeagentai/issue/ANT-169) and [ANT-176](https://linear.app/paigeagentai/issue/ANT-176).

## Baseline: Vercel (current)
- Vercel Pro: ~$20/user/mo + usage (bandwidth, build minutes, serverless). For a static SPA with moderate traffic, likely $20-60/mo.
- Includes: CDN, TLS, preview deployments, rollback, build infra, zero ops.
- Hidden costs: vendor lock-in for routing/headers; limited control over host; per-seat pricing scales.

## Option A: Coolify on a single VPS (preferred candidate)
- VPS (e.g. Hetzner CPX21: 3 vCPU/4GB): ~$8-12/mo. Storage/backup +$2-5/mo.
- Cloudflare: free tier (DNS + proxy + basic WAF) sufficient for preview; Pro $20/mo if advanced WAF needed.
- Domain: existing; preview subdomain no extra cost.
- Ops labor: initial setup 4-8h; ongoing ~2-4h/mo (updates, cert renewal mostly automated).
- Total estimate: $10-35/mo infra + ops labor. ~$120-420/yr infra.

## Option B: Docker on VPS without Coolify (manual)
- Same infra cost; higher ops labor (manual compose, cert, rollback). Not recommended unless Coolify disqualified.

## Option C: AWS (ECS/Fargate or EC2)
- Higher base cost ($30-80/mo) + complexity; not justified for static SPA. Listed for completeness; not recommended.

## Comparison summary
| Dimension | Vercel | Coolify/VPS | Manual Docker | AWS |
|---|---|---|---|---|
| Monthly infra (est) | $20-60 | $10-35 | $10-35 | $30-80 |
| Ops labor | very low | low | medium | high |
| Control/ownership | low | high | high | high |
| Rollback | built-in | image-based | manual | complex |
| TLS/CDN | built-in | Let's Encrypt + CF | manual + CF | ALB+CF |
| Vendor lock-in | medium | low | low | medium |

## Recommendation
- Keep Vercel for production now (zero-risk, low ops).
- Stand up Coolify preview on a small VPS to validate parity and ops cost.
- Re-evaluate production migration only after: (a) preview parity proven, (b) ops runbook tested including rollback, (c) measured cost over >=1 month, (d) owner approval. No automatic migration.
- Do NOT spend/provision until owner authorizes host account and budget.

## Evidence gaps
- No real host provisioned (no authorization). All costs are estimates from public pricing; must be re-measured on actual invoice.
- No load/availability measurement yet.
