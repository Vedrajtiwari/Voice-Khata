/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { Volume2 } from 'lucide-react';
import {
  ActiveParchi,
  AppScreen,
  AppSettings,
  AppTab,
  Customer,
  KhataDatabase,
  ParchiItem,
  SpokenLanguage,
  StoreProfile,
  Transaction,
} from './types/khata';
import {
  commitParchiToDb,
  createDefaultParchi,
  getParchiItemTotal,
  loadDatabase,
  recordCustomerJama,
  resetDatabase,
  restockInventoryInDb,
  settleTransactionInDb,
  updateSettingsInDb,
  updateStoreProfileInDb,
} from './services/db';
import { askGalaAssistant, checkGeminiStatus, parseVoiceOrder } from './services/galaApi';
import { parseHinglishLocal } from './services/parser';
import {
  buildCustomerReadbackScripts,
  buildCustomerSelectedScripts,
  MISSING_CUSTOMER_DISPLAY_TEXT,
  MISSING_CUSTOMER_HINDI_PROMPT,
  MISSING_CUSTOMER_PHONETIC_PROMPT,
  playRealHindiTTS,
  playSoundboxChime,
  sanitizeCurrencyValue,
  speakHindi,
} from './services/tts';
import { AppHeader } from './components/AppHeader';
import { FloatingNavDock } from './components/FloatingNavDock';
import { ProfileDrawer } from './components/ProfileDrawer';
import { CounterTab, SavedBannerInfo } from './components/CounterTab';
import { HisaabTab } from './components/HisaabTab';
import { UdhaarStockTab } from './components/UdhaarStockTab';
import { TradeAuditScreen } from './components/TradeAuditScreen';
import { AuthScreen, FeaturesScreen } from './components/EcosystemScreens';
import { OnboardingTourModal } from './components/OnboardingTourModal';

const TOUR_COMPLETED_KEY = 'voice_khata_tour_completed';

export default function App() {
  const [db, setDb] = useState<KhataDatabase>(() => loadDatabase());
  const [activeTab, setActiveTab] = useState<AppTab>('counter');
  const [activeScreen, setActiveScreen] = useState<AppScreen>('workspace');
  const [udhaarInitialSubTab, setUdhaarInitialSubTab] = useState<'udhaar' | 'stock'>('udhaar');
  const [highlightedCustomerId, setHighlightedCustomerId] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [geminiAvailable, setGeminiAvailable] = useState(false);
  const [isParsing, setIsParsing] = useState(false);
  const [isSpeakingAudio, setIsSpeakingAudio] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [savedBanner, setSavedBanner] = useState<SavedBannerInfo | null>(null);
  const [selectedTxId, setSelectedTxId] = useState<string>(() => db.transactions[0]?.id ?? 'tx-104');
  const toastTimerRef = useRef<number | null>(null);
  const isPristineDemoRef = useRef(true);
  const justSavedRef = useRef(false);

  const [tourOpen, setTourOpen] = useState<boolean>(() => {
    try {
      return localStorage.getItem(TOUR_COMPLETED_KEY) !== 'true';
    } catch {
      return false;
    }
  });

  const [activeParchi, setActiveParchi] = useState<ActiveParchi>(() =>
    createDefaultParchi(db.customers, db.inventory)
  );

  // Clean 3-option Theme synchronization (light | dark | system)
  useEffect(() => {
    const root = document.documentElement;
    const media = window.matchMedia('(prefers-color-scheme: dark)');

    const applyTheme = () => {
      const effective =
        db.settings.theme === 'system'
          ? media.matches
            ? 'dark'
            : 'light'
          : db.settings.theme;
      root.setAttribute('data-theme', effective);
      root.classList.toggle('dark', effective === 'dark');
    };

    applyTheme();
    if (db.settings.theme === 'system') {
      media.addEventListener('change', applyTheme);
      return () => media.removeEventListener('change', applyTheme);
    }
  }, [db.settings.theme]);

  useEffect(() => {
    checkGeminiStatus().then(setGeminiAvailable);
  }, []);

  const showToast = (msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
    }, 3400);
  };

  const completeTour = () => {
    try {
      localStorage.setItem(TOUR_COMPLETED_KEY, 'true');
    } catch {
      // Ignore storage errors
    }
    setTourOpen(false);
  };

  const lowStockItems = useMemo(
    () => db.inventory.filter((i) => i.qty <= i.lowThreshold),
    [db.inventory]
  );

  const totalUdhaar = useMemo(
    () => db.customers.reduce((sum, c) => sum + c.balance, 0),
    [db.customers]
  );

  const selectedTx = useMemo(
    () => db.transactions.find((t) => t.id === selectedTxId) ?? db.transactions[0],
    [db.transactions, selectedTxId]
  );

  const handleUpdateSettings = (patch: Partial<AppSettings>, toastMsg?: string) => {
    setDb((prev) => updateSettingsInDb(prev, patch));
    if (toastMsg) showToast(toastMsg);
  };

  const mergeParchiItems = (existing: ParchiItem[], incoming: ParchiItem[]): ParchiItem[] => {
    const result = [...existing];
    incoming.forEach((inc, idx) => {
      const sameIdx = result.findIndex(
        (ex) =>
          ex.id === inc.id &&
          ex.unit.toLowerCase() === inc.unit.toLowerCase() &&
          ex.rate === inc.rate &&
          ex.customTotal === undefined &&
          inc.customTotal === undefined
      );
      if (sameIdx !== -1) {
        result[sameIdx] = {
          ...result[sameIdx],
          qty: result[sameIdx].qty + inc.qty,
          wasCorrected: result[sameIdx].wasCorrected || inc.wasCorrected,
        };
      } else {
        const idExists = result.some((ex) => ex.id === inc.id);
        result.push(idExists ? { ...inc, id: `${inc.id}-${Date.now()}-${idx}` } : inc);
      }
    });
    return result;
  };

  const handleResetDatabase = () => {
    const fresh = resetDatabase();
    setDb(fresh);
    setActiveParchi(createDefaultParchi(fresh.customers, fresh.inventory));
    setSelectedTxId(fresh.transactions[0]?.id ?? 'tx-104');
    setSavedBanner(null);
    setHighlightedCustomerId(null);
    isPristineDemoRef.current = true;
    justSavedRef.current = false;
    showToast('Demo database restored!');
  };

  const handleClearCounter = () => {
    isPristineDemoRef.current = false;
    justSavedRef.current = false;
    setActiveParchi({
      customerId: null,
      customerName: null,
      previousUdhaar: 0,
      cashPaid: 0,
      rawTranscript: '',
      wrongPhrase: null,
      correctedPhrase: null,
      items: [],
      confidence: 100,
      replyHindi: 'पर्ची साफ हो गई है। माइक दबाकर नया ऑर्डर बोलें।',
      needsCustomerPrompt: false,
      isJamaEntry: false,
    });
    setSavedBanner(null);
    showToast('Active Parchi cleared.');
  };

  const handleProcessVoiceText = async (text: string, options?: { fromMic?: boolean }) => {
    setSavedBanner(null);

    let parsedParchi: ActiveParchi;
    let warning: string | undefined;

    if (db.settings.useCloudAI && geminiAvailable) {
      setIsParsing(true);
      const res = await parseVoiceOrder({
        transcript: text,
        customers: db.customers,
        inventory: db.inventory,
        language: db.settings.language,
        useCloudAI: db.settings.useCloudAI,
        geminiAvailable,
      });
      parsedParchi = res.parchi;
      warning = res.warning;
      setIsParsing(false);
    } else {
      parsedParchi = parseHinglishLocal(text, db.customers, db.inventory);
    }

    const isSameOrUnassignedCustomer =
      !activeParchi.customerName ||
      !parsedParchi.customerName ||
      activeParchi.customerName.toLowerCase() === parsedParchi.customerName.toLowerCase();

    const shouldAppend =
      !isPristineDemoRef.current &&
      !justSavedRef.current &&
      activeParchi.items.length > 0 &&
      !activeParchi.isJamaEntry &&
      !parsedParchi.isJamaEntry &&
      isSameOrUnassignedCustomer;

    let finalParchi: ActiveParchi;

    if (shouldAppend) {
      const mergedItems =
        parsedParchi.items.length > 0
          ? mergeParchiItems(activeParchi.items, parsedParchi.items)
          : activeParchi.items;
      const resolvedCustomerId = parsedParchi.customerId ?? activeParchi.customerId;
      const resolvedCustomerName = parsedParchi.customerName ?? activeParchi.customerName;
      const resolvedPrevUdhaar = parsedParchi.customerName
        ? parsedParchi.previousUdhaar
        : activeParchi.previousUdhaar;
      const resolvedCashPaid = activeParchi.cashPaid + parsedParchi.cashPaid;
      const needsCustomerPrompt = !resolvedCustomerName;
      const subtotal = mergedItems.reduce((sum, item) => sum + getParchiItemTotal(item), 0);
      const net = Math.max(0, subtotal + resolvedPrevUdhaar - resolvedCashPaid);

      const mergedReply =
        parsedParchi.items.length === 0
          ? parsedParchi.replyHindi
          : needsCustomerPrompt
          ? MISSING_CUSTOMER_DISPLAY_TEXT
          : buildCustomerSelectedScripts({
              customerName: resolvedCustomerName,
              todaySubtotal: subtotal,
              previousBalance: resolvedPrevUdhaar,
              cashPaid: resolvedCashPaid,
              netBalance: net,
              isJamaEntry: false,
            }).hindiText;

      finalParchi = {
        customerId: resolvedCustomerId,
        customerName: resolvedCustomerName,
        previousUdhaar: resolvedPrevUdhaar,
        cashPaid: resolvedCashPaid,
        rawTranscript: activeParchi.rawTranscript
          ? `${activeParchi.rawTranscript} + ${parsedParchi.rawTranscript}`
          : parsedParchi.rawTranscript,
        wrongPhrase: parsedParchi.wrongPhrase ?? activeParchi.wrongPhrase,
        correctedPhrase: parsedParchi.correctedPhrase ?? activeParchi.correctedPhrase,
        items: mergedItems,
        confidence: parsedParchi.confidence,
        replyHindi: mergedReply,
        needsCustomerPrompt,
        isJamaEntry: false,
      };
    } else {
      finalParchi = parsedParchi;
    }

    if (!finalParchi.needsCustomerPrompt && finalParchi.customerName && finalParchi.items.length > 0) {
      const sub = finalParchi.isJamaEntry
        ? 0
        : sanitizeCurrencyValue(
            finalParchi.items.reduce((sum, item) => sum + getParchiItemTotal(item), 0)
          );
      const prev = sanitizeCurrencyValue(finalParchi.previousUdhaar);
      const cash = sanitizeCurrencyValue(finalParchi.cashPaid);
      const net = sanitizeCurrencyValue(Math.max(0, sub + prev - cash));
      const scripts = buildCustomerSelectedScripts({
        customerName: finalParchi.customerName,
        todaySubtotal: sub,
        previousBalance: prev,
        cashPaid: cash,
        netBalance: net,
        isJamaEntry: finalParchi.isJamaEntry,
      });
      finalParchi = {
        ...finalParchi,
        replyHindi: scripts.hindiText,
      };
    }

    isPristineDemoRef.current = false;
    justSavedRef.current = false;
    setActiveParchi(finalParchi);

    if (warning) {
      showToast(warning);
    } else if (finalParchi.items.length === 0 && !finalParchi.isJamaEntry) {
      showToast('आइटम साफ नहीं मिला — जैसे बोलें: "2 किलो आटा 50 रुपये"');
    }

    if (finalParchi.needsCustomerPrompt) {
      playTwoLayerWithIndicator(MISSING_CUSTOMER_HINDI_PROMPT, MISSING_CUSTOMER_PHONETIC_PROMPT);
    } else if (options?.fromMic || db.settings.autoSpeak) {
      if (finalParchi.customerName && finalParchi.items.length > 0) {
        const sub = finalParchi.isJamaEntry
          ? 0
          : sanitizeCurrencyValue(
              finalParchi.items.reduce((sum, item) => sum + getParchiItemTotal(item), 0)
            );
        const prev = sanitizeCurrencyValue(finalParchi.previousUdhaar);
        const cash = sanitizeCurrencyValue(finalParchi.cashPaid);
        const net = sanitizeCurrencyValue(Math.max(0, sub + prev - cash));
        const scripts = buildCustomerSelectedScripts({
          customerName: finalParchi.customerName,
          todaySubtotal: sub,
          previousBalance: prev,
          cashPaid: cash,
          netBalance: net,
          isJamaEntry: finalParchi.isJamaEntry,
        });
        playTwoLayerWithIndicator(scripts.hindiText, scripts.phoneticText);
      } else {
        speakWithIndicator(finalParchi.replyHindi);
      }
    }
  };

  const playTwoLayerWithIndicator = (hindiText: string, phoneticText: string) => {
    setIsSpeakingAudio(true);
    playRealHindiTTS(hindiText, phoneticText, {
      onStart: () => setIsSpeakingAudio(true),
      onEnd: () => setIsSpeakingAudio(false),
    });
  };

  const speakWithIndicator = (text: string) => {
    setIsSpeakingAudio(true);
    speakHindi(text, {
      onStart: () => setIsSpeakingAudio(true),
      onEnd: () => setIsSpeakingAudio(false),
    });
  };

  const handleSelectCustomerForParchi = (customer: Customer | null, customName?: string) => {
    isPristineDemoRef.current = false;
    const matchedByName =
      !customer && customName
        ? db.customers.find((c) => c.name.toLowerCase() === customName.trim().toLowerCase()) ?? null
        : customer;

    const name = matchedByName ? matchedByName.name : (customName?.trim() || 'Walk-in');
    const prevBal = sanitizeCurrencyValue(matchedByName ? matchedByName.balance : 0);
    const subtotal = activeParchi.isJamaEntry
      ? 0
      : sanitizeCurrencyValue(
          activeParchi.items.reduce((sum, i) => sum + getParchiItemTotal(i), 0)
        );
    const cashPaid = sanitizeCurrencyValue(activeParchi.cashPaid);
    const net = sanitizeCurrencyValue(Math.max(0, subtotal + prevBal - cashPaid));

    const scripts = buildCustomerSelectedScripts({
      customerName: name,
      todaySubtotal: subtotal,
      previousBalance: prevBal,
      cashPaid,
      netBalance: net,
      isJamaEntry: activeParchi.isJamaEntry,
    });

    setActiveParchi((prev) => ({
      ...prev,
      customerId: matchedByName?.id ?? null,
      customerName: name,
      previousUdhaar: prevBal,
      needsCustomerPrompt: false,
      replyHindi: scripts.hindiText,
    }));
    showToast(scripts.hindiText);
    playTwoLayerWithIndicator(scripts.hindiText, scripts.phoneticText);
  };

  const handleReadAloudParchi = () => {
    const subtotal = activeParchi.isJamaEntry
      ? 0
      : sanitizeCurrencyValue(
          activeParchi.items.reduce((sum, i) => sum + getParchiItemTotal(i), 0)
        );
    const previousBalance = sanitizeCurrencyValue(activeParchi.previousUdhaar);
    const cashPaid = sanitizeCurrencyValue(activeParchi.cashPaid);
    const netBalance = sanitizeCurrencyValue(Math.max(0, subtotal + previousBalance - cashPaid));

    const itemsSummary =
      !activeParchi.isJamaEntry && activeParchi.items.length > 0
        ? activeParchi.items
            .slice(0, 3)
            .map((item) => item.hindi || item.name)
            .join(' और ')
        : '';

    const itemsPhoneticSummary =
      !activeParchi.isJamaEntry && activeParchi.items.length > 0
        ? activeParchi.items
            .slice(0, 3)
            .map((item) => item.name)
            .join(' aur ')
        : '';

    const scripts = buildCustomerReadbackScripts({
      customerName: activeParchi.customerName,
      subtotal,
      previousBalance,
      cashPaid,
      netBalance,
      itemsSummary,
      itemsPhoneticSummary,
      isJamaEntry: activeParchi.isJamaEntry,
    });

    setActiveParchi((prev) => ({
      ...prev,
      replyHindi: scripts.hindiText,
    }));
    showToast(scripts.hindiText);
    playTwoLayerWithIndicator(scripts.hindiText, scripts.phoneticText);
  };

  const handleUpdateParchiItemQty = (itemId: string, delta: number) => {
    isPristineDemoRef.current = false;
    justSavedRef.current = false;
    setActiveParchi((prev) => ({
      ...prev,
      items: prev.items
        .map((item) => {
          if (item.id !== itemId) return item;
          const nextQty = Math.max(0, item.qty + delta);
          const { customTotal: _dropCustomTotal, ...rest } = item;
          return { ...rest, qty: nextQty };
        })
        .filter((item) => item.qty > 0),
    }));
  };

  const handleRemoveParchiItem = (itemId: string) => {
    isPristineDemoRef.current = false;
    justSavedRef.current = false;
    setActiveParchi((prev) => ({
      ...prev,
      items: prev.items.filter((item) => item.id !== itemId),
    }));
  };

  const handleAddManualParchiItem = (newItem: ParchiItem) => {
    isPristineDemoRef.current = false;
    justSavedRef.current = false;
    setActiveParchi((prev) => {
      const updatedItems = mergeParchiItems(prev.items, [newItem]);
      const needsCust = !prev.customerName;
      return {
        ...prev,
        isJamaEntry: false,
        items: updatedItems,
        needsCustomerPrompt: needsCust,
      };
    });
    showToast(`${newItem.name} added to Parchi`);
  };

  const handleConfirmParchi = () => {
    if (activeParchi.items.length === 0) return;
    if (!activeParchi.customerName) {
      playTwoLayerWithIndicator(MISSING_CUSTOMER_HINDI_PROMPT, MISSING_CUSTOMER_PHONETIC_PROMPT);
      setActiveParchi((prev) => ({
        ...prev,
        needsCustomerPrompt: true,
        replyHindi: MISSING_CUSTOMER_DISPLAY_TEXT,
      }));
      showToast('पहले ग्राहक का नाम चुनिए।');
      return;
    }

    const { nextDb, savedTx, savedCustomer } = commitParchiToDb(db, activeParchi);
    isPristineDemoRef.current = false;
    justSavedRef.current = true;
    setDb(nextDb);
    setSelectedTxId(savedTx.id);
    setSavedBanner({
      customerId: savedCustomer.id,
      customerName: savedCustomer.name,
      netBalance: savedTx.netBalance,
      billNumber: savedTx.billNumber,
    });
    const savedReply = `${savedCustomer.name} के खाते में बिल ${savedTx.billNumber} सेव हो गया है। अब कुल बाकी ${savedTx.netBalance} रुपये है।`;
    setActiveParchi((prev) => ({
      ...prev,
      customerId: savedCustomer.id,
      previousUdhaar: savedTx.netBalance,
      cashPaid: 0,
      replyHindi: savedReply,
    }));
    showToast(`Saved to ${savedCustomer.name}'s Khata!`);

    if (db.settings.soundboxMode) {
      void playSoundboxChime();
    }
    if (db.settings.autoSpeak) {
      const readbackScripts = buildCustomerReadbackScripts({
        customerName: savedCustomer.name,
        subtotal: savedTx.subtotal,
        previousBalance: savedTx.previousBalance,
        cashPaid: savedTx.cashPaid,
        netBalance: savedTx.netBalance,
        isJamaEntry: savedTx.paymentMode === 'Jama',
      });
      playTwoLayerWithIndicator(readbackScripts.hindiText, readbackScripts.phoneticText);
    }
  };

  const handleViewInKhata = (customerId: string) => {
    setHighlightedCustomerId(customerId);
    setUdhaarInitialSubTab('udhaar');
    setActiveScreen('workspace');
    setActiveTab('udhaar');
  };

  const handleAskGala = async (question: string) => {
    const { answer } = await askGalaAssistant({
      question,
      db,
      geminiAvailable,
    });
    return answer;
  };

  const handleRecordJama = (customerId: string, amount: number, note: string) => {
    setDb((prev) => recordCustomerJama(prev, customerId, amount, note));
    setHighlightedCustomerId(customerId);
    showToast(`₹${amount.toLocaleString('en-IN')} Jama recorded!`);
    if (db.settings.soundboxMode) {
      void playSoundboxChime();
    }
    speakHindi(`${Math.round(amount)} रुपये जमा लिख लिया गया है। धन्यवाद!`);
  };

  const handleRestock = (updates: Array<{ id: string; addQty: number }>, label: string) => {
    setDb((prev) => restockInventoryInDb(prev, updates));
    showToast(`Godown updated: ${label}`);
  };

  const handleSettleTx = (txId: string) => {
    setDb((prev) => settleTransactionInDb(prev, txId));
    showToast('Trade line marked settled!');
  };

  const handleSaveStoreAccount = (profile: StoreProfile, language: SpokenLanguage) => {
    setDb((prev) => {
      const updatedProfile = updateStoreProfileInDb(prev, profile);
      return updateSettingsInDb(updatedProfile, { language });
    });
    setActiveScreen('workspace');
    setActiveTab('counter');
    showToast(`Welcome, ${profile.storeName}!`);
  };

  return (
    <div className="relative min-h-screen flex flex-col bg-[var(--vk-canvas)] text-[var(--vk-text-primary)] transition-colors duration-200 overflow-x-hidden">
      {/* Subtle Ambient Radial Color Glows */}
      <div className="pointer-events-none fixed inset-0 overflow-hidden z-0 no-print" aria-hidden="true">
        <div className="absolute -top-32 -left-24 h-[420px] w-[420px] rounded-full bg-emerald-500/12 dark:bg-emerald-500/10 blur-3xl" />
        <div className="absolute top-1/4 -right-28 h-[380px] w-[380px] rounded-full bg-amber-500/10 dark:bg-amber-500/10 blur-3xl" />
        <div className="absolute -bottom-32 left-1/3 h-[360px] w-[360px] rounded-full bg-rose-500/8 dark:bg-rose-500/10 blur-3xl" />
      </div>

      <AppHeader
        activeScreen={activeScreen}
        activeTab={activeTab}
        onSelectTab={(tab) => {
          setActiveScreen('workspace');
          setActiveTab(tab);
          if (tab !== 'udhaar') setHighlightedCustomerId(null);
        }}
        onOpenDrawer={() => setDrawerOpen(true)}
        onBackFromAudit={() => {
          setActiveScreen('workspace');
          setActiveTab('hisaab');
        }}
        settings={db.settings}
        onUpdateSettings={handleUpdateSettings}
        onClearCounter={handleClearCounter}
        onReplayTour={() => setTourOpen(true)}
        lowStockItems={lowStockItems}
        onJumpToStock={() => {
          setUdhaarInitialSubTab('stock');
          setActiveScreen('workspace');
          setActiveTab('udhaar');
        }}
      />

      <main className="relative z-10 flex-1 w-full max-w-[1360px] mx-auto px-4 sm:px-6 pt-5 pb-32 lg:pb-14">
        {activeScreen === 'workspace' && activeTab === 'counter' && (
          <CounterTab
            db={db}
            activeParchi={activeParchi}
            isParsing={isParsing}
            isSpeakingAudio={isSpeakingAudio}
            geminiAvailable={geminiAvailable}
            savedBanner={savedBanner}
            onViewInKhata={handleViewInKhata}
            onDismissSavedBanner={() => setSavedBanner(null)}
            onProcessVoiceText={handleProcessVoiceText}
            onSelectCustomerForParchi={handleSelectCustomerForParchi}
            onReadAloudParchi={handleReadAloudParchi}
            onUpdateParchiItemQty={handleUpdateParchiItemQty}
            onRemoveParchiItem={handleRemoveParchiItem}
            onAddManualParchiItem={handleAddManualParchiItem}
            onUpdateCashPaid={(amt) => setActiveParchi((prev) => ({ ...prev, cashPaid: amt }))}
            onConfirmParchi={handleConfirmParchi}
            onAskGala={handleAskGala}
            onShowToast={showToast}
            storeProfile={db.storeProfile}
          />
        )}

        {activeScreen === 'workspace' && activeTab === 'hisaab' && (
          <HisaabTab
            db={db}
            geminiAvailable={geminiAvailable}
            onAskGala={handleAskGala}
            onOpenTradeAudit={(tx: Transaction) => {
              setSelectedTxId(tx.id);
              setActiveScreen('trade-audit');
            }}
          />
        )}

        {activeScreen === 'workspace' && activeTab === 'udhaar' && (
          <UdhaarStockTab
            key={`${udhaarInitialSubTab}-${highlightedCustomerId ?? 'all'}`}
            db={db}
            geminiAvailable={geminiAvailable}
            initialSubTab={udhaarInitialSubTab}
            highlightedCustomerId={highlightedCustomerId}
            onRecordJama={handleRecordJama}
            onRestock={handleRestock}
            onShowToast={showToast}
          />
        )}

        {activeScreen === 'trade-audit' && selectedTx && (
          <TradeAuditScreen
            db={db}
            geminiAvailable={geminiAvailable}
            selectedTx={selectedTx}
            onSelectTx={(tx) => setSelectedTxId(tx.id)}
            onSettleTx={handleSettleTx}
            onBackToCounter={() => {
              setActiveScreen('workspace');
              setActiveTab('counter');
            }}
          />
        )}

        {activeScreen === 'features' && (
          <FeaturesScreen
            todaySales={db.todaySales}
            totalUdhaar={totalUdhaar}
            onOpenCounter={() => {
              setActiveScreen('workspace');
              setActiveTab('counter');
            }}
            onOpenAuth={() => setActiveScreen('auth')}
          />
        )}

        {activeScreen === 'auth' && (
          <AuthScreen
            storeProfile={db.storeProfile}
            language={db.settings.language}
            onSaveStoreAccount={handleSaveStoreAccount}
            onSkipToCounter={() => {
              setActiveScreen('workspace');
              setActiveTab('counter');
            }}
          />
        )}
      </main>

      {activeScreen === 'workspace' && (
        <FloatingNavDock
          activeTab={activeTab}
          uiLanguage={db.settings.uiLanguage}
          onSelectTab={(tab) => {
            setActiveTab(tab);
            if (tab === 'udhaar') {
              setUdhaarInitialSubTab('udhaar');
            } else {
              setHighlightedCustomerId(null);
            }
          }}
        />
      )}

      <ProfileDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        storeProfile={db.storeProfile}
        settings={db.settings}
        geminiAvailable={geminiAvailable}
        onUpdateSettings={handleUpdateSettings}
        onResetDatabase={handleResetDatabase}
        onReplayTour={() => setTourOpen(true)}
        onNavigateScreen={(screen) => setActiveScreen(screen)}
      />

      <OnboardingTourModal
        open={tourOpen}
        uiLanguage={db.settings.uiLanguage}
        onComplete={completeTour}
      />

      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-24 lg:bottom-6 right-4 sm:right-6 z-50 max-w-sm rounded-2xl bg-gradient-to-r from-emerald-600 to-teal-700 text-white border border-white/20 px-4 py-3 shadow-2xl flex items-center gap-2.5 text-sm font-semibold no-print"
        >
          <Volume2 className="w-4 h-4 shrink-0 text-emerald-200" />
          <span>{toast}</span>
        </div>
      )}
    </div>
  );
}
