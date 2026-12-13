const kstDateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Seoul',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export function getKstDateString(date = new Date()) {
  return kstDateFormatter.format(date);
}

export function createSupabasePriceStore(supabase) {
  async function getTodayPrice(supplementId, observedDate) {
    const { data, error } = await supabase
      .from('yb_supplement_prices_daily')
      .select('supplement_id, observed_date, price, min_price_first_observed_at, url')
      .eq('supplement_id', supplementId)
      .eq('observed_date', observedDate)
      .maybeSingle();

    if (error) {
      throw new Error(`DB 조회 실패 (supplement_id=${supplementId}): ${error.message}`);
    }

    return data ?? null;
  }

  async function updateIfLower({ supplementId, observedDate, price, observedAt, url }) {
    const { data, error } = await supabase
      .from('yb_supplement_prices_daily')
      .update({
        price,
        min_price_first_observed_at: observedAt,
        url,
      })
      .eq('supplement_id', supplementId)
      .eq('observed_date', observedDate)
      .gt('price', price)
      .select('supplement_id, observed_date, price, min_price_first_observed_at, url');

    if (error) {
      throw new Error(`DB 갱신 실패 (supplement_id=${supplementId}): ${error.message}`);
    }

    return Array.isArray(data) && data.length > 0
      ? { action: 'updated', row: data[0] }
      : { action: 'unchanged', row: null };
  }

  async function saveDailyMinPrice({ supplementId, observedDate, price, observedAt, url, hasExistingRow }) {
    if (!hasExistingRow) {
      const { data, error } = await supabase
        .from('yb_supplement_prices_daily')
        .insert({
          supplement_id: supplementId,
          observed_date: observedDate,
          price,
          min_price_first_observed_at: observedAt,
          url,
        })
        .select('supplement_id, observed_date, price, min_price_first_observed_at, url')
        .single();

      if (!error) {
        return { action: 'inserted', row: data };
      }

      if (error.code === '23505') {
        return updateIfLower({ supplementId, observedDate, price, observedAt, url });
      }

      throw new Error(`DB 삽입 실패 (supplement_id=${supplementId}): ${error.message}`);
    }

    return updateIfLower({ supplementId, observedDate, price, observedAt, url });
  }

  return {
    getTodayPrice,
    saveDailyMinPrice,
  };
}
