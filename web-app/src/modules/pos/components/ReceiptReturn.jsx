import { useState } from 'react';
import Modal from '../../../components/ui/Modal';
import Button from '../../../components/ui/Button';
import { getPosSaleDetail, listPosSales } from '../../../services/posApi';
import SaleReturnModal from './SaleReturnModal';

export default function ReceiptReturn({ onClose, onSaved }) {
    const [number, setNumber] = useState('');
    const [detail, setDetail] = useState(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    async function lookup(event) {
        event.preventDefault();
        const search = number.trim().toUpperCase();
        if (!search || busy) return;
        setBusy(true);
        setError('');
        try {
            const { sales } = await listPosSales({ search, limit: 20 });
            const matches = sales.filter(sale => sale.transaction_number?.toUpperCase() === search);
            if (matches.length !== 1 || !matches[0].sale_id) {
                setError('No unique match. Check the full receipt number and try again.');
                return;
            }
            const result = await getPosSaleDetail(matches[0].sale_id);
            if (result.sale?.transactionNumber?.toUpperCase() !== search) {
                setError('The receipt could not be verified. Check the number and try again.');
                return;
            }
            setDetail(result);
        } catch (err) {
            setError(err.message || 'Could not look up this receipt. Try again.');
        } finally {
            setBusy(false);
        }
    }

    if (detail) return <SaleReturnModal isOpen saleDetail={detail} onClose={onClose} onSaved={onSaved} />;
    return (
        <Modal isOpen onClose={onClose} title="Return items by receipt">
            <form onSubmit={lookup} className="space-y-4">
                <label className="block text-sm font-semibold text-primary-900">
                    Receipt number
                    <input className="input mt-2 w-full" value={number} disabled={busy}
                        maxLength={100} placeholder="Enter the full receipt number"
                        onChange={e => { setNumber(e.target.value); setError(''); }} />
                </label>
                {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
                <Button type="submit" fullWidth isLoading={busy} isDisabled={!number.trim() || busy}>
                    Find receipt
                </Button>
            </form>
        </Modal>
    );
}
