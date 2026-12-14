let make_adder n = fun x -> x + n
let add5 = make_adder 5
let () = print_int (add5 10); print_newline ()
let adders = List.map make_adder [1; 2; 3]
let () = List.iter (fun f -> print_int (f 10)) adders; print_newline ()
let counter =
  let count = ref 0 in
  fun () -> incr count; !count
let _ = counter ()
let _ = counter ()
let () = print_int (counter ()); print_newline ()
let compose_all fs x = List.fold_left (fun acc f -> f acc) x fs
let () = print_int (compose_all [succ; (fun x -> x * 2); pred] 4); print_newline ()
